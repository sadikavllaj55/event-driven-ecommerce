import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ConsumeMessage } from 'amqplib';
import type pg from 'pg';
import { EventConsumer } from '../src/events/consumer.ts';
import { nextStatus } from '../src/events/handlers/orders.ts';
import type { RabbitConnection } from '../src/events/rabbitmq.ts';
import { logger } from './helpers/fakes.ts';

function fakePool(opts: { duplicate?: boolean; connectError?: boolean } = {}) {
  const queries: string[] = [];
  const pool = {
    async connect() {
      if (opts.connectError) throw new Error('db down');
      return {
        async query(sql: string) {
          queries.push(sql.trim().split(/\s+/).slice(0, 2).join(' '));
          return { rowCount: sql.includes('assistant_processed_events') && opts.duplicate ? 0 : 1, rows: [] };
        },
        release() {},
      };
    },
  } as unknown as pg.Pool;
  return { pool, queries };
}

function fakeChannel() {
  const calls: { op: string; exchange?: string; key?: string; headers?: Record<string, unknown> }[] = [];
  return {
    calls,
    ack: () => calls.push({ op: 'ack' }),
    nack: () => calls.push({ op: 'nack' }),
    publish: (exchange: string, key: string, _c: Buffer, props: { headers?: Record<string, unknown> }, cb: (err?: Error) => void) => {
      calls.push({ op: 'publish', exchange, key, headers: props.headers });
      cb();
      return true;
    },
  };
}

const msg = (routingKey: string, body: string, headers: Record<string, unknown> = {}, messageId?: string) =>
  ({ content: Buffer.from(body), fields: { routingKey }, properties: { headers, messageId } }) as unknown as ConsumeMessage;

const consumer = (pool: pg.Pool, handler: () => Promise<void>) =>
  new EventConsumer({ rabbit: { exchange: 'orders' } as RabbitConnection, pool, logger, retryDelaysMs: [1_000, 10_000] }).on('payment.failed', handler);

test('consumer: handler runs inside a transaction with the dedupe key, then acks', async () => {
  const { pool, queries } = fakePool();
  let calls = 0;
  const ch = fakeChannel();
  await consumer(pool, async () => void calls++).handle(ch, msg('payment.failed', '{"order_id":"x"}', {}, 'evt-1'));
  assert.equal(calls, 1);
  assert.deepEqual(queries, ['BEGIN', 'INSERT INTO', 'COMMIT']);
  assert.deepEqual(ch.calls, [{ op: 'ack' }]);
});

test('consumer: duplicates are acked without running the handler', async () => {
  let calls = 0;
  const ch = fakeChannel();
  await consumer(fakePool({ duplicate: true }).pool, async () => void calls++).handle(ch, msg('payment.failed', '{}', {}, 'evt-1'));
  assert.equal(calls, 0);
  assert.deepEqual(ch.calls, [{ op: 'ack' }]);
});

test('consumer: failures go to increasing retry tiers, keeping the original routing key, then to the DLQ', async () => {
  const failing = async () => {
    throw new Error('downstream 503');
  };
  const first = fakeChannel();
  await consumer(fakePool().pool, failing).handle(first, msg('payment.failed', '{}'));
  assert.deepEqual(first.calls[0], {
    op: 'publish',
    exchange: '',
    key: 'assistant.events.retry.1000',
    headers: { 'x-attempt': 1, 'x-original-routing-key': 'payment.failed', 'x-last-error': 'downstream 503' },
  });
  assert.equal(first.calls[1].op, 'ack');

  // Retried copies arrive via the default exchange with the queue name as routing key.
  const second = fakeChannel();
  await consumer(fakePool().pool, failing).handle(second, msg('assistant.events', '{}', { 'x-attempt': 1, 'x-original-routing-key': 'payment.failed' }));
  assert.equal(second.calls[0].key, 'assistant.events.retry.10000');

  const last = fakeChannel();
  await consumer(fakePool().pool, failing).handle(last, msg('assistant.events', '{}', { 'x-attempt': 2, 'x-original-routing-key': 'payment.failed' }));
  assert.equal(last.calls[0].exchange, 'assistant.events.dlx');
  assert.equal(last.calls[0].headers!['x-dead-letter-reason'], 'downstream 503');
});

test('consumer: invalid JSON is dead-lettered immediately; unknown keys are acked; DB outages are retried', async () => {
  const bad = fakeChannel();
  await consumer(fakePool().pool, async () => {}).handle(bad, msg('payment.failed', '{nope'));
  assert.equal(bad.calls[0].exchange, 'assistant.events.dlx');

  const unknown = fakeChannel();
  await consumer(fakePool().pool, async () => {}).handle(unknown, msg('user.registered', '{}'));
  assert.deepEqual(unknown.calls, [{ op: 'ack' }]);

  const down = fakeChannel();
  await consumer(fakePool({ connectError: true }).pool, async () => {}).handle(down, msg('payment.failed', '{}'));
  assert.equal(down.calls[0].key, 'assistant.events.retry.1000');
});

test('order status never regresses when saga events arrive late', () => {
  assert.equal(nextStatus(undefined, 'pending'), 'pending');
  assert.equal(nextStatus('pending', 'stock_reserved'), 'stock_reserved');
  assert.equal(nextStatus('payment_failed', 'stock_reserved'), 'payment_failed');
  assert.equal(nextStatus('payment_failed', 'pending'), 'payment_failed');
});
