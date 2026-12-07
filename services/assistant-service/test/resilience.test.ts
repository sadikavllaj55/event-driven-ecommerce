import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Semaphore, OverloadedError } from '../src/resilience/semaphore.ts';
import { CircuitBreaker, CircuitOpenError } from '../src/resilience/circuitBreaker.ts';
import { OllamaHostPool } from '../src/llm/hostPool.ts';
import { toFloat32 } from '../src/rag/embeddingCache.ts';

const tick = () => new Promise((r) => setImmediate(r));

test('semaphore: limit, FIFO hand-off, full queue rejects with Retry-After, wait timeout, abort', async () => {
  const s = new Semaphore({ name: 'chat', limit: 1, maxQueue: 2, maxWaitMs: 50 });
  const r1 = await s.acquire();
  const order: number[] = [];
  const w2 = s.acquire().then((r) => (order.push(2), r));
  const ctrl = new AbortController();
  const w3 = s.acquire(ctrl.signal);
  await assert.rejects(s.acquire(), (e: unknown) => e instanceof OverloadedError && e.retryAfterSeconds >= 1);
  ctrl.abort(new Error('client left'));
  await assert.rejects(w3, /client left/);
  assert.equal(s.waiting, 1);
  r1();
  const r2 = await w2;
  assert.deepEqual(order, [2]);
  await assert.rejects(s.acquire(), (e: unknown) => e instanceof OverloadedError && /waited longer/.test((e as Error).message));
  r2();
  assert.equal(s.active, 0);
});

test('circuit breaker: opens after consecutive failures, fails fast, half-open trial closes or reopens', async () => {
  let now = 0;
  const cb = new CircuitBreaker({ name: 'svc', failureThreshold: 2, cooldownMs: 1_000, now: () => now, isFailure: (e) => !(e as Error).message.includes('404') });
  const boom = () => Promise.reject(new Error('503'));
  await assert.rejects(cb.exec(() => Promise.reject(new Error('404'))));
  await assert.rejects(cb.exec(boom));
  assert.equal(cb.state, 'closed', 'client errors do not count');
  await assert.rejects(cb.exec(boom));
  assert.equal(cb.state, 'open');
  let calls = 0;
  await assert.rejects(cb.exec(async () => void calls++), CircuitOpenError);
  assert.equal(calls, 0, 'fails fast without calling the dependency');

  now = 1_000;
  assert.equal(cb.state, 'half_open');
  await assert.rejects(cb.exec(boom));
  assert.equal(cb.state, 'open', 'failed trial reopens');
  now = 2_000;
  assert.equal(await cb.exec(async () => 'ok'), 'ok');
  assert.equal(cb.state, 'closed');
});

test('host pool: least-loaded routing, skips hosts with an open circuit, aborts are not failures', async () => {
  const pool = new OllamaHostPool(['http://a', 'http://b'], { failureThreshold: 1, cooldownMs: 60_000 });
  let releaseA!: () => void;
  const busy = pool.exec((h) => new Promise((r) => (releaseA = () => r(h))));
  await tick();
  assert.equal(await pool.exec(async (h) => h), 'http://b', 'the idle host is chosen');
  releaseA();
  await busy;

  const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
  await assert.rejects(pool.exec(() => Promise.reject(abort)));
  assert.ok(pool.snapshot().every((h) => h.state === 'closed'), 'client aborts do not trip circuits');

  // Host b refuses connections; once its circuit opens (threshold 1), every call goes to a.
  const flaky = async (h: string) => (h === 'http://b' ? Promise.reject(new Error('ECONNREFUSED')) : h);
  for (let i = 0; i < 3 && pool.snapshot().find((h) => h.url === 'http://b')!.state !== 'open'; i++) await pool.exec(flaky).catch(() => {});
  const hosts = await Promise.all(Array.from({ length: 4 }, () => pool.exec(async (h) => h)));
  assert.deepEqual([...new Set(hosts)], ['http://a']);
  assert.equal(pool.snapshot().find((h) => h.url === 'http://b')!.state, 'open');
});

test('cached vectors decode from Buffers at unaligned offsets (Redis buffers share a pool)', () => {
  const vector = [0.25, -1.5, 3];
  const bytes = Buffer.from(new Float32Array(vector).buffer);
  const unaligned = Buffer.concat([Buffer.from([0]), bytes]).subarray(1);
  assert.notEqual(unaligned.byteOffset % 4, 0);
  assert.deepEqual(Array.from(toFloat32(unaligned)), vector);
});
