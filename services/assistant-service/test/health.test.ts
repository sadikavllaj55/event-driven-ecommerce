import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp, type AppDeps } from '../src/api/server.ts';
import { createLogger } from '../src/observability/logger.ts';
import { AssistantMetrics } from '../src/observability/metrics.ts';

const logger = createLogger({ LOG_LEVEL: 'info', NODE_ENV: 'test', OTEL_SERVICE_NAME: 'test' });

async function withServer(overrides: Partial<AppDeps>, fn: (base: string) => Promise<void>) {
  const app = createApp({ logger, checks: {}, readyTimeoutMs: 100, isShuttingDown: () => false, ...overrides });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.close();
  }
}

test('/health is up regardless of dependencies', async () => {
  await withServer({ checks: { ollama: () => Promise.reject(new Error('down')) } }, async (base) => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).status, 'ok');
    assert.ok(res.headers.get('x-request-id'));
  });
});

test('/ready returns 200 when all checks pass', async () => {
  await withServer({ checks: { postgres: async () => {}, redis: async () => {} } }, async (base) => {
    const res = await fetch(`${base}/ready`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.status, 'ready');
    assert.equal(body.checks.postgres.status, 'up');
  });
});

test('/ready returns 503 with per-dependency errors, including timeouts', async () => {
  const checks = {
    postgres: async () => {},
    ollama: () => Promise.reject(new Error('missing models: qwen3:8b')),
    rabbitmq: () => new Promise(() => {}),
  };
  await withServer({ checks }, async (base) => {
    const res = await fetch(`${base}/ready`);
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.status, 'not_ready');
    assert.equal(body.checks.postgres.status, 'up');
    assert.match(body.checks.ollama.error, /missing models/);
    assert.match(body.checks.rabbitmq.error, /timed out after 100ms/);
  });
});

test('/ready returns 503 while shutting down', async () => {
  await withServer({ isShuttingDown: () => true }, async (base) => {
    const res = await fetch(`${base}/ready`);
    assert.equal(res.status, 503);
    assert.equal((await res.json()).status, 'shutting_down');
  });
});

test('/metrics exposes Prometheus text and the live Ollama queue depth', async () => {
  const metrics = new AssistantMetrics({ toolNames: [], ollamaQueueDepth: () => 3, ollamaUp: () => false });
  await withServer({ metrics }, async (base) => {
    const res = await fetch(`${base}/metrics`);
    const body = await res.text();
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type')!, /text\/plain/);
    assert.match(body, /# HELP ollama_queue_depth/);
    assert.match(body, /ollama_queue_depth 3/);
    assert.match(body, /assistant_ollama_up 0/);
  });
});

test('propagates a valid X-Request-Id and rejects malformed ones', async () => {
  await withServer({}, async (base) => {
    const ok = await fetch(`${base}/health`, { headers: { 'x-request-id': 'abc-123' } });
    assert.equal(ok.headers.get('x-request-id'), 'abc-123');
    const bad = await fetch(`${base}/health`, { headers: { 'x-request-id': 'x'.repeat(200) } });
    assert.notEqual(bad.headers.get('x-request-id'), 'x'.repeat(200));
  });
});

test('unknown routes return JSON 404 and invalid JSON returns 400', async () => {
  await withServer({}, async (base) => {
    const notFound = await fetch(`${base}/nope`);
    assert.equal(notFound.status, 404);
    assert.equal((await notFound.json()).error, 'not_found');
    const badJson = await fetch(`${base}/nope`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' });
    assert.equal(badJson.status, 400);
  });
});
