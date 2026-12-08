import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LangfuseScoreClient } from '../src/observability/langfuse.ts';

test('submits a boolean feedback score linked to its trace without forwarding comment text', async () => {
  let url = '';
  let options: RequestInit | undefined;
  const client = new LangfuseScoreClient({
    baseUrl: 'http://langfuse:3000/',
    publicKey: 'pk-test',
    secretKey: 'sk-test',
    fetchImpl: async (input, init) => {
      url = String(input);
      options = init;
      return new Response(null, { status: 202 });
    },
  });

  await client.scoreFeedback({
    id: '5f1c46e9-13c9-4cfa-bc2d-95f2a04b56e7',
    traceId: '0123456789abcdef0123456789abcdef',
    rating: 'down',
  });

  assert.equal(url, 'http://langfuse:3000/api/public/scores');
  assert.equal(new Headers(options?.headers).get('authorization'), `Basic ${Buffer.from('pk-test:sk-test').toString('base64')}`);
  assert.deepEqual(JSON.parse(String(options?.body)), [
    {
      id: '5f1c46e9-13c9-4cfa-bc2d-95f2a04b56e7',
      traceId: '0123456789abcdef0123456789abcdef',
      name: 'user-feedback',
      value: 0,
      dataType: 'BOOLEAN',
    },
  ]);
});

test('reports Langfuse score-ingestion failures', async () => {
  const client = new LangfuseScoreClient({
    baseUrl: 'http://langfuse:3000',
    publicKey: 'pk-test',
    secretKey: 'sk-test',
    fetchImpl: async () => new Response(null, { status: 503 }),
  });

  await assert.rejects(
    client.scoreFeedback({
      id: '5f1c46e9-13c9-4cfa-bc2d-95f2a04b56e7',
      traceId: '0123456789abcdef0123456789abcdef',
      rating: 'up',
    }),
    /HTTP 503/,
  );
});
