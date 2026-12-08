import { test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { chunkMarkdown, parseDocument } from '../src/rag/markdown.ts';
import { HybridRetriever, reciprocalRankFusion } from '../src/rag/hybridRetriever.ts';
import { retrievalRankingMetrics } from '../src/rag/eval.ts';
import type { Embedder } from '../src/rag/embedder.ts';
import type { Reranker } from '../src/rag/reranker.ts';
import { logger } from './helpers/fakes.ts';

const doc = (body: string, meta = 'title: Selling\nlang: en\naudience: seller\nupdated_at: 2026-12-06\nsource: FaqPage') => `---\n${meta}\n---\n${body}`;

test('parseDocument validates front-matter and salts the checksum with the embedding model', () => {
  const a = parseDocument('selling', doc('## A\ntext'), 'bge-m3');
  assert.equal(a.meta.audience, 'seller');
  assert.notEqual(a.checksum, parseDocument('selling', doc('## A\ntext'), 'nomic-embed-text').checksum);
  assert.throws(() => parseDocument('x', '## no front-matter'), /missing front-matter/);
  assert.throws(() => parseDocument('x', doc('x', 'title: X\nlang: english\naudience: everyone\nupdated_at: today\nsource: s')), /lang.*audience.*updated_at/s);
});

test('chunkMarkdown: one chunk per ## section, long sections split on paragraphs with overlap', () => {
  const short = chunkMarkdown('Selling', 'Intro line.\n\n## Photos\nUp to N photos.\n\n## Managing\nPause or delete.');
  assert.deepEqual(short.map((c) => [c.heading, c.content]), [
    ['Selling', 'Intro line.'],
    ['Photos', 'Up to N photos.'],
    ['Managing', 'Pause or delete.'],
  ]);

  const paragraphs = Array.from({ length: 6 }, (_, i) => `P${i} ${'word '.repeat(80)}`.trim());
  const long = chunkMarkdown('T', `## Big\n${paragraphs.join('\n\n')}`, 250, 0.15);
  assert.ok(long.length > 1 && long.every((c) => c.heading === 'Big'));
  assert.ok(long.every((c) => c.content.length / 4 <= 250 + 110), 'windows respect the token budget');
  // Overlap: each window after the first starts with the previous window's last paragraph.
  for (let i = 1; i < long.length; i++) {
    const prevLast = long[i - 1].content.split('\n\n').at(-1)!;
    assert.ok(long[i].content.startsWith(prevLast), `window ${i} overlaps`);
  }
  assert.deepEqual(long.map((c) => c.position), long.map((_, i) => i));
});

test('reciprocalRankFusion rewards items ranked well by both methods', () => {
  const fused = [...reciprocalRankFusion([['a', 'b', 'c'], ['c', 'a', 'd']]).keys()];
  assert.deepEqual(fused, ['a', 'c', 'b', 'd']);
});

test('retrieval ranking metrics score multiple relevant chunks at the requested cutoff', () => {
  const metrics = retrievalRankingMetrics(['Chunk A', 'Chunk B'], ['Chunk B', 'Unrelated', 'Chunk A'], 2);
  assert.equal(metrics.recallAtK, 0.5);
  assert.equal(metrics.mrr, 1);
  assert.ok(Math.abs(metrics.ndcgAtK - 1 / (1 + 1 / Math.log2(3))) < 1e-12);
  assert.deepEqual(retrievalRankingMetrics(['Chunk A'], [], 5), { recallAtK: 0, mrr: 0, ndcgAtK: 0 });
  assert.throws(() => retrievalRankingMetrics([], [], 5), /at least one relevant title/);
  assert.throws(() => retrievalRankingMetrics(['Chunk A'], [], 0), /k must be a positive integer/);
});

type Row = { id: string; heading: string; content: string; title: string; url: string | null; slug: string; similarity: number };
const row = (id: string, similarity: number): Row => ({ id, heading: `H${id}`, content: `content ${id}`, title: 'Doc', url: '/faq', slug: 'doc', similarity });

function fakePool(vectorRows: Row[], keywordRows: Row[]) {
  const queries: { sql: string; params: unknown[] }[] = [];
  const pool = {
    async query(sql: string, params: unknown[]) {
      queries.push({ sql, params });
      const rows = sql.includes('plainto_tsquery') ? keywordRows : vectorRows;
      return { rows, rowCount: rows.length };
    },
  } as unknown as pg.Pool;
  return { pool, queries };
}
const embedder: Embedder = { model: 'fake', embed: async (t) => t.map(() => [0.1]), embedQuery: async () => [0.1] };
const opts = { language: 'sq', k: 3, signal: new AbortController().signal };

test('HybridRetriever: language/audience filters, RRF order, absolute + relative similarity gate', async () => {
  const { pool, queries } = fakePool([row('a', 0.8), row('b', 0.65), row('c', 0.5)], [row('d', 0.62), row('a', 0.8)]);
  const r = new HybridRetriever({ pool, embedder, logger });
  const result = await r.retrieve('how do I pause a listing', { ...opts, audience: 'seller' });
  assert.deepEqual(queries[0].params.slice(1, 4), [['en', 'sq'], ['all', 'seller'], null]);
  // RRF: d (keyword #1) outranks b (vector #2). c (0.50) falls outside the 0.2 window of the best (0.80);
  // d is a keyword-only hit kept on its own similarity.
  assert.deepEqual(result.map((x) => x.id), ['a', 'd', 'b']);
  assert.equal(result[0].title, 'Doc › Ha');

  const offTopic = new HybridRetriever({ pool: fakePool([row('x', 0.38)], []).pool, embedder, logger });
  assert.deepEqual(await offTopic.retrieve('weather tomorrow', opts), []);
});

test('HybridRetriever: reranker scores decide order and threshold; failures fall back to similarity', async () => {
  const rows = [row('a', 0.8), row('b', 0.7)];
  const reranker: Reranker = { name: 'fake', rerank: async () => new Map([['a', 0.2], ['b', 0.9]]) };
  const ranked = await new HybridRetriever({ pool: fakePool(rows, []).pool, embedder, logger, reranker }).retrieve('q', opts);
  assert.deepEqual(ranked.map((x) => [x.id, x.score]), [['b', 0.9]]);

  const broken: Reranker = { name: 'broken', rerank: async () => { throw new Error('down'); } };
  const fallback = await new HybridRetriever({ pool: fakePool(rows, []).pool, embedder, logger, reranker: broken }).retrieve('q', opts);
  assert.deepEqual(fallback.map((x) => x.id), ['a', 'b']);
});

import { lexicalGrounding } from '../src/guardrails/grounding.ts';

test('lexicalGrounding: word overlap, exact numbers, and non-factual sentences', () => {
  const sources = 'The marketplace has not published policies on shipping methods, delivery times, returns, refunds or seller fees. Up to 4 photos per listing.';
  const r = lexicalGrounding(
    'Returns policies are not yet published by the marketplace [1]. You can add up to 5 photos. Shipping is free worldwide. If you need help, contact the support team. 📞 Want me to connect you?',
    sources,
  );
  assert.deepEqual(r.unsupported, ['You can add up to 5 photos.', 'Shipping is free worldwide.']);
  assert.equal(r.supported.length, 3);
  assert.deepEqual(lexicalGrounding('Up to 4 photos per listing.', sources).unsupported, []);
  // Invented claim assembled from source vocabulary (observed live) must not pass.
  assert.deepEqual(lexicalGrounding('Returns are handled by the seller, as the marketplace hasn’t published specific return policies.', sources).unsupported.length, 1);
  assert.deepEqual(lexicalGrounding("I don't have information about PayPal. Accepted payment methods are not specified.", sources).unsupported, []);
});
