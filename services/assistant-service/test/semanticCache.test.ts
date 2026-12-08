import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Redis } from 'ioredis';
import type { Embedder } from '../src/rag/embedder.ts';
import { SemanticCache } from '../src/cache/semanticCache.ts';

test('semantic answer buckets are isolated by selected prompt version', async () => {
  const keys: string[] = [];
  const redis = {
    lrange: async (key: string) => {
      keys.push(key);
      return [];
    },
  } as unknown as Redis;
  const embedder: Embedder = {
    model: 'test-model',
    embed: async () => [[1, 0]],
    embedQuery: async () => [1, 0],
  };
  const cache = new SemanticCache({
    redis,
    embedder,
    namespace: async (version = 'baseline@v1') => `${version}:kb`,
  });

  await cache.lookup('How do I sign in?', undefined, 'baseline@v1');
  await cache.lookup('How do I sign in?', undefined, 'concise@v2');

  assert.deepEqual(keys, [
    'assistant:scache:baseline@v1:kb',
    'assistant:scache:concise@v2:kb',
  ]);
});
