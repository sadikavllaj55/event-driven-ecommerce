import assert from 'node:assert/strict';
import { test } from 'node:test';
import type pg from 'pg';
import { createLogger } from '../src/observability/logger.ts';
import type { LlmGateway, LlmRequest } from '../src/llm/router.ts';
import { OnlineEvaluationService } from '../src/evals/onlineEvaluation.ts';

const messageId = 'c0d0e173-2489-4db4-b0aa-6e25e5bf7549';
const logger = createLogger({ LOG_LEVEL: 'warn', NODE_ENV: 'test', OTEL_SERVICE_NAME: 'test' });

test('samples at the configured rate without putting conversation text in the sampling row', async () => {
  const statements: Array<{ sql: string; params?: unknown[] }> = [];
  const pool = {
    query: async (sql: string, params?: unknown[]) => {
      statements.push({ sql, params });
      return { rows: [], rowCount: 1 };
    },
  } as unknown as pg.Pool;
  const service = new OnlineEvaluationService({
    pool,
    llm: { chat: async () => { throw new Error('judge should not run during enqueue'); } },
    logger,
    sampleRate: 0.01,
    random: () => 0.005,
  });

  assert.equal(await service.sample({ messageId, intent: 'policy_question', language: 'en', promptVersion: 'v1' }), true);
  assert.deepEqual(statements[0].params, [messageId, 'policy_question', 'en', 'v1']);
  assert.doesNotMatch(statements[0].sql, /question|answer|content/i);
});

test('scores stored turns locally, redacts PII, and persists only metrics', async () => {
  const requests: LlmRequest[] = [];
  const statements: Array<{ sql: string; params?: unknown[] }> = [];
  const pool = {
    query: async (sql: string, params?: unknown[]) => {
      statements.push({ sql, params });
      if (sql.includes('WITH candidate')) {
        return {
          rows: [{
            messageId,
            intent: 'account_help',
            language: 'en',
            attempts: 1,
            question: 'Please email me at private@example.com',
            answer: 'Call 555-123-4567 to update your account.',
          }],
        };
      }
      return { rows: [], rowCount: 1 };
    },
  } as unknown as pg.Pool;
  const llm: LlmGateway = {
    async chat(request) {
      requests.push(request);
      return {
        content: JSON.stringify({ answerRelevancy: 0.9, tone: 0.8, languageMatch: true }),
        toolCalls: [],
        model: 'qwen3:14b',
        usage: { promptTokens: 10, completionTokens: 10 },
        fallbackUsed: false,
        durationMs: 1,
      };
    },
  };
  const service = new OnlineEvaluationService({ pool, llm, logger, sampleRate: 0.01, random: () => 0 });

  assert.equal(await service.processNext(), true);
  assert.doesNotMatch(requests[0].messages[1].content, /private@example\.com|555-123-4567/);
  assert.match(requests[0].messages[1].content, /\[email\]/);
  assert.match(requests[0].messages[1].content, /\[phone\]/);
  const persisted = statements.find(({ sql }) => sql.includes("SET status = 'scored'"));
  assert.ok(persisted);
  assert.deepEqual(persisted.params, [messageId, 'qwen3:14b', 0.9, 0.8, true]);
  assert.ok(!JSON.stringify(persisted.params).includes('private@example.com'));
});
