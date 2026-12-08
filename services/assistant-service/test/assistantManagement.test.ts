import { test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { KnowledgeDocumentValidationError, KnowledgeManagementService } from '../src/rag/knowledgeManagement.ts';
import { ingestMarkdown } from '../src/rag/ingest.ts';
import type { Embedder } from '../src/rag/embedder.ts';
import { PromptVariantService } from '../src/support/promptVariants.ts';
import { logger } from './helpers/fakes.ts';

const markdown = `---
title: Account guide
lang: en
audience: all
updated_at: 2026-12-07
source: Verified account help
---

## Sign in

Use the email address linked to your account to sign in.
`;

test('prompt assignment is stable per user and follows configured traffic weights', async () => {
  const pool = {
    query: async () => ({
      rows: [
        { name: 'baseline', version: 1, instructions: '', traffic_percent: 50 },
        { name: 'concise', version: 1, instructions: 'Be concise.', traffic_percent: 50 },
      ],
    }),
  } as unknown as pg.Pool;
  const service = new PromptVariantService(pool, async () => true);
  const first = await service.select('user-17');
  assert.deepEqual(await service.select('user-17'), first);

  const assigned = new Set(
    await Promise.all(Array.from({ length: 100 }, (_, i) => service.select(`user-${i}`).then((variant) => variant.promptVersion))),
  );
  assert.deepEqual([...assigned].sort(), ['baseline@v1', 'concise@v1']);
});

test('disabled prompt rollout forces the baseline and skips variant assignment', async () => {
  let queries = 0;
  const pool = {
    query: async () => {
      queries += 1;
      return { rows: [{ name: 'green', version: 1, instructions: 'New prompt.', traffic_percent: 100 }] };
    },
  } as unknown as pg.Pool;
  const service = new PromptVariantService(pool);

  assert.deepEqual(await service.select('user-17'), { promptVersion: 'baseline@v1', instructions: '' });
  assert.equal(queries, 0);
});

test('prompt traffic rejects allocations that do not total 100 before opening a transaction', async () => {
  let connected = false;
  const pool = { connect: async () => (connected = true) } as unknown as pg.Pool;
  await assert.rejects(new PromptVariantService(pool).setTraffic([{ id: 'variant', trafficPercent: 99 }]), /total 100/);
  assert.equal(connected, false);
});

test('knowledge Markdown is embedded and stored as a managed, versioned document', async () => {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  let embedCalls = 0;
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      statements.push({ sql, values });
      if (sql.includes('INSERT INTO kb_documents')) return { rows: [{ id: 'document-id', version: 1 }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
    release: () => {},
  };
  const pool = {
    query: async () => ({ rows: [] }),
    connect: async () => client,
  } as unknown as pg.Pool;
  const embedder: Embedder = {
    model: 'test-embedding-model',
    embed: async (texts) => {
      embedCalls += 1;
      return texts.map(() => Array<number>(1024).fill(0.01));
    },
    embedQuery: async () => Array<number>(1024).fill(0.01),
  };
  const result = await ingestMarkdown('account-guide', markdown, { pool, embedder, logger }, { managed: true });

  assert.deepEqual(result, { version: 1, chunks: 1, unchanged: false });
  assert.equal(embedCalls, 1);
  const documentInsert = statements.find((statement) => statement.sql.includes('INSERT INTO kb_documents'));
  assert.equal(documentInsert?.values?.[8], markdown);
  assert.equal(documentInsert?.values?.[9], true);
  assert.equal(statements.filter((statement) => statement.sql.includes('INSERT INTO kb_chunks')).length, 1);
  assert.ok(statements.some((statement) => statement.sql === 'COMMIT'));
});

test('knowledge editing rejects invalid or empty Markdown before doing any embedding work', async () => {
  let embedCalls = 0;
  const service = new KnowledgeManagementService({
    pool: {} as pg.Pool,
    embedder: {
      model: 'test-embedding-model',
      embed: async () => {
        embedCalls += 1;
        return [];
      },
      embedQuery: async () => [],
    },
    logger,
  });
  await assert.rejects(service.save('bad-doc', 'no front matter'), KnowledgeDocumentValidationError);
  await assert.rejects(service.save('empty-doc', markdown.split('## Sign in')[0] + '## Sign in\n'), KnowledgeDocumentValidationError);
  assert.equal(embedCalls, 0);
});
