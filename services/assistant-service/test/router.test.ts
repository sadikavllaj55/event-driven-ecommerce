import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ModelRouter, LlmError } from '../src/llm/router.ts';
import { logger } from './helpers/fakes.ts';

type Behavior = {
  status?: number;
  chunks?: string[];
  stallMs?: number;
  disconnectAfterChunks?: boolean;
  capabilities?: string[];
};

/** Fake Ollama HTTP API: /api/show and streaming /api/chat (NDJSON), per model behavior. */
function fakeOllama(behaviors: Record<string, Behavior>) {
  const requests: { model: string; body: Record<string, unknown> }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}'));
    const b = behaviors[body.model] ?? { status: 404 };
    if (url.endsWith('/api/show')) {
      if (b.status === 404) return new Response(JSON.stringify({ error: `model "${body.model}" not found` }), { status: 404 });
      return Response.json({ capabilities: b.capabilities ?? ['completion'] });
    }
    requests.push({ model: body.model, body });
    if (b.status && b.status !== 200) return new Response(JSON.stringify({ error: 'overloaded' }), { status: b.status });
    const signal = init?.signal;
    const stream = new ReadableStream({
      async start(controller) {
        const enc = new TextEncoder();
        for (const c of b.chunks ?? []) controller.enqueue(enc.encode(JSON.stringify({ message: { role: 'assistant', content: c }, done: false }) + '\n'));
        if (b.disconnectAfterChunks) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          const cause = Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
          controller.error(new TypeError('Ollama stream disconnected', { cause }));
          return;
        }
        if (b.stallMs) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, b.stallMs);
            signal?.addEventListener('abort', () => {
              clearTimeout(timer);
              controller.error(signal.reason);
              resolve();
            });
          });
          if (signal?.aborted) return;
        }
        controller.enqueue(enc.encode(JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 12, eval_count: 3 }) + '\n'));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
  };
  return { fetchImpl, requests };
}

const roles = (models: string[], firstTokenTimeoutMs = 100) => ({
  agent: { models, firstTokenTimeoutMs, totalTimeoutMs: 1_000 },
  router: { models, firstTokenTimeoutMs, totalTimeoutMs: 1_000 },
  safety: { models, firstTokenTimeoutMs, totalTimeoutMs: 1_000 },
  vision: { models, firstTokenTimeoutMs, totalTimeoutMs: 1_000 },
});

test('streams tokens, reports usage, and sends think:false only to thinking-capable models', async () => {
  const { fetchImpl, requests } = fakeOllama({
    qwen: { chunks: ['Hel', 'lo'], capabilities: ['completion', 'tools', 'thinking'] },
    llama: { chunks: ['Hi'] },
  });

  test('forwards image data to the configured vision model', async () => {
    const { fetchImpl, requests } = fakeOllama({ 'qwen2.5vl:7b': { chunks: ['A red jacket.'] } });
    const router = new ModelRouter({
      host: 'http://ollama',
      roles: roles(['qwen2.5vl:7b']),
      logger,
      fetch: fetchImpl,
    });
    const result = await router.chat({
      role: 'vision',
      task: 'image-search',
      messages: [{ role: 'user', content: 'Describe the item.', images: ['encoded-image'] }],
    });
    assert.equal(result.content, 'A red jacket.');
    assert.deepEqual((requests[0].body.messages as Array<{ images?: string[] }>)[0].images, ['encoded-image']);
  });
  const router = new ModelRouter({ host: 'http://ollama', roles: roles(['qwen']), logger, fetch: fetchImpl });
  const tokens: string[] = [];
  const result = await router.chat({ role: 'agent', task: 't', messages: [], onToken: (d) => tokens.push(d) });
  assert.deepEqual(tokens, ['Hel', 'lo']);
  assert.equal(result.content, 'Hello');
  assert.deepEqual(result.usage, { promptTokens: 12, completionTokens: 3 });
  assert.equal(requests[0].body.think, false);

  const plain = new ModelRouter({ host: 'http://ollama', roles: roles(['llama']), logger, fetch: fetchImpl });
  await plain.chat({ role: 'agent', task: 't', messages: [] });
  assert.equal('think' in requests[1].body, false);
});

test('falls back to the next model on overload, missing model, or first-token timeout', async () => {
  const { fetchImpl, requests } = fakeOllama({
    busy: { status: 503 },
    slow: { stallMs: 5_000 },
    good: { chunks: ['ok'] },
  });
  const router = new ModelRouter({ host: 'http://ollama', roles: roles(['busy', 'missing', 'slow', 'good']), logger, fetch: fetchImpl });
  const result = await router.chat({ role: 'agent', task: 't', messages: [] });
  assert.equal(result.model, 'good');
  assert.equal(result.fallbackUsed, true);
  assert.deepEqual(requests.map((r) => r.model), ['busy', 'slow', 'good']);
});

test('gracefully rejects an Ollama disconnect mid-stream and accepts a fresh retry', async () => {
  const primary: Behavior = { chunks: ['partial'], disconnectAfterChunks: true };
  const { fetchImpl, requests } = fakeOllama({
    primary,
    fallback: { chunks: ['fallback answer'] },
  });
  const router = new ModelRouter({
    host: 'http://ollama',
    roles: roles(['primary', 'fallback']),
    logger,
    fetch: fetchImpl,
  });
  const partialTokens: string[] = [];

  await assert.rejects(
    router.chat({
      role: 'agent',
      task: 'generate',
      messages: [],
      onToken: (token) => partialTokens.push(token),
    }),
    (err: unknown) => {
      assert.ok(err instanceof LlmError);
      assert.equal(err.model, 'primary');
      assert.equal(err.retryable, true);
      return true;
    },
  );
  assert.deepEqual(partialTokens, ['partial']);
  assert.deepEqual(requests.map((request) => request.model), ['primary']);

  primary.disconnectAfterChunks = false;
  primary.chunks = ['recovered answer'];
  const retryTokens: string[] = [];
  const retry = await router.chat({
    role: 'agent',
    task: 'generate',
    messages: [],
    onToken: (token) => retryTokens.push(token),
  });

  assert.equal(retry.content, 'recovered answer');
  assert.deepEqual(retryTokens, ['recovered answer']);
  assert.deepEqual(requests.map((request) => request.model), ['primary', 'primary']);
});

test('does not fall back once tokens were streamed to the client', async () => {
  const { fetchImpl } = fakeOllama({ partial: { chunks: ['Hal'], stallMs: 5_000 }, good: { chunks: ['ok'] } });
  const router = new ModelRouter({
    host: 'http://ollama',
    roles: { ...roles(['partial', 'good']), agent: { models: ['partial', 'good'], firstTokenTimeoutMs: 1_000, totalTimeoutMs: 100 } },
    logger,
    fetch: fetchImpl,
  });
  await assert.rejects(router.chat({ role: 'agent', task: 't', messages: [], onToken: () => {} }), (err: unknown) => {
    assert.ok(err instanceof LlmError);
    assert.match(err.message, /partial: total timeout/);
    return true;
  });
});
