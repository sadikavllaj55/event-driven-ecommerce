import { test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { AssistantAnalyticsService } from '../src/support/analytics.ts';

test('assistant analytics derives outcome and CSAT rates without dividing by zero', async () => {
  const pool = {
    query: async (sql: string) => {
      if (sql.includes('WITH days AS')) return { rows: [{ date: '2026-12-07', count: 4 }] };
      if (sql.includes('percentile_cont')) {
        return { rows: [{ answered: 3, handoffs: 1, p50_latency_ms: 125, p95_latency_ms: 250, input_tokens: 800, output_tokens: 220 }] };
      }
      if (sql.includes('GROUP BY COALESCE(intent')) return { rows: [{ intent: 'order_status', count: 4 }] };
      if (sql.includes('FROM assistant_feedback')) return { rows: [{ positive: 3, negative: 1 }] };
      if (sql.includes('assistant_online_evaluations') && sql.includes('GROUP BY date_trunc')) {
        return {
          rows: [{
            week_start: '2026-12-07',
            sample_count: 2,
            answer_relevancy: 0.9,
            tone: 0.8,
            language_match_rate: 1,
          }],
        };
      }
      if (sql.includes('assistant_online_evaluations')) {
        return { rows: [{ sample_count: 2, answer_relevancy: 0.9, tone: 0.8, language_match_rate: 1 }] };
      }
      return { rows: [{ question: 'Where is my order?', intent: 'order_status', count: 2 }] };
    },
  } as unknown as pg.Pool;

  const analytics = await new AssistantAnalyticsService(pool).dashboard(30);
  assert.equal(analytics.outcomes.resolutionRate, 0.75);
  assert.equal(analytics.outcomes.handoffRate, 0.25);
  assert.equal(analytics.csat.score, 0.75);
  assert.equal(analytics.csat.responses, 4);
  assert.equal(analytics.performance.inputTokens, 800);
  assert.equal(analytics.onlineEvaluation.sampleCount, 2);
  assert.equal(analytics.onlineEvaluation.answerRelevancy, 0.9);
  assert.equal(analytics.onlineEvaluation.weekly[0].weekStart, '2026-12-07');
  assert.equal(analytics.topUnanswered[0].count, 2);
});

test('assistant analytics reports unavailable rates and CSAT when there is no activity', async () => {
  const pool = {
    query: async (sql: string) => {
      if (sql.includes('WITH days AS')) return { rows: [] };
      if (sql.includes('percentile_cont')) {
        return { rows: [{ answered: 0, handoffs: 0, p50_latency_ms: null, p95_latency_ms: null, input_tokens: 0, output_tokens: 0 }] };
      }
      if (sql.includes('FROM assistant_feedback')) return { rows: [{ positive: 0, negative: 0 }] };
      if (sql.includes('assistant_online_evaluations') && sql.includes('GROUP BY date_trunc')) return { rows: [] };
      if (sql.includes('assistant_online_evaluations')) {
        return { rows: [{ sample_count: 0, answer_relevancy: null, tone: null, language_match_rate: null }] };
      }
      return { rows: [] };
    },
  } as unknown as pg.Pool;

  const analytics = await new AssistantAnalyticsService(pool).dashboard(7);
  assert.equal(analytics.outcomes.resolutionRate, null);
  assert.equal(analytics.outcomes.handoffRate, null);
  assert.equal(analytics.csat.score, null);
  assert.equal(analytics.csat.responses, 0);
  assert.equal(analytics.onlineEvaluation.sampleCount, 0);
  assert.equal(analytics.onlineEvaluation.weekly.length, 0);
});
