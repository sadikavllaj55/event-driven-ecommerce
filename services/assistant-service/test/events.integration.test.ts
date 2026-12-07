// Postgres integration tests (run with TEST_DATABASE_URL, e.g. the compose Postgres on :5433).
// Each run uses a throwaway schema, so the dev database is never touched.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { runMigrations } from '../src/infra/migrations.ts';
import { EventConsumer } from '../src/events/consumer.ts';
import { registerOrderHandlers } from '../src/events/handlers/orders.ts';
import { Outbox, OutboxRelay } from '../src/events/outbox.ts';
import type { RabbitConnection } from '../src/events/rabbitmq.ts';
import { createApp } from '../src/api/server.ts';
import { logger } from './helpers/fakes.ts';

const url = process.env.TEST_DATABASE_URL;
const skip = !url && 'set TEST_DATABASE_URL to run Postgres integration tests';
const schema = `test_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
let pool: pg.Pool;

before(async () => {
  if (!url) return;
  const admin = new pg.Pool({ connectionString: url });
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();
  pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema},public` });
  await runMigrations(pool);
});

after(async () => {
  if (!url) return;
  await pool.query(`DROP SCHEMA ${schema} CASCADE`);
  await pool.end();
});

const ack = { ack() {}, nack() {}, publish: (_e: string, _k: string, _c: Buffer, _p: unknown, cb: (e?: Error) => void) => (cb(), true) };
async function deliver(consumer: EventConsumer, routingKey: string, body: unknown, messageId = randomUUID()) {
  await consumer.handle(ack, { content: Buffer.from(JSON.stringify(body)), fields: { routingKey }, properties: { headers: {}, messageId } } as never);
}

test('migrations are idempotent', { skip }, async () => {
  assert.deepEqual(await runMigrations(pool), []);
});

test('saga projection: out-of-order events, no status regression, one notification despite redelivery', { skip }, async () => {
  const consumer = new EventConsumer({ rabbit: { exchange: 'orders' } as RabbitConnection, pool, logger });
  registerOrderHandlers(consumer);
  const orderId = randomUUID();
  const buyer = randomUUID();

  // payment.failed arrives before order.created; the late stock.reserved must not regress the status.
  await deliver(consumer, 'payment.failed', { order_id: orderId, success: false, reason: 'card declined' }, 'evt-pay');
  await deliver(consumer, 'payment.failed', { order_id: orderId, success: false, reason: 'card declined' }, 'evt-pay'); // redelivery
  let n = await pool.query('SELECT count(*)::int AS n FROM assistant_notifications WHERE order_id = $1', [orderId]);
  assert.equal(n.rows[0].n, 0, 'buyer unknown yet');

  await deliver(consumer, 'order.created', { id: orderId, buyer_id: buyer, status: 'pending', total_cents: 2099, items: [], created_at: new Date().toISOString() });
  await deliver(consumer, 'stock.reserved', { order_id: orderId, success: true });

  const { rows } = await pool.query('SELECT status, buyer_id, reason, total_cents FROM assistant_order_projection WHERE order_id = $1', [orderId]);
  assert.deepEqual(rows[0], { status: 'payment_failed', buyer_id: buyer, reason: 'card declined', total_cents: 2099 });
  n = await pool.query('SELECT count(*)::int AS n FROM assistant_notifications WHERE order_id = $1 AND user_id = $2', [orderId, buyer]);
  assert.equal(n.rows[0].n, 1);

  // Notifications API is scoped to the user.
  const app = createApp({ logger, checks: {}, readyTimeoutMs: 100, isShuttingDown: () => false, notificationsPool: pool });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const mine = await (await fetch(`${base}/assistant/notifications`, { headers: { 'x-user-id': buyer } })).json();
    assert.equal(mine.unread, 1);
    assert.match(mine.notifications[0].message, new RegExp(`order #${orderId.slice(0, 8)} \\(€20.99\\) didn't go through`));
    const other = await (await fetch(`${base}/assistant/notifications`, { headers: { 'x-user-id': randomUUID() } })).json();
    assert.equal(other.notifications.length, 0);
    const read = await fetch(`${base}/assistant/notifications/${mine.notifications[0].id}/read`, { method: 'POST', headers: { 'x-user-id': buyer } });
    assert.equal(read.status, 204);
    assert.equal((await (await fetch(`${base}/assistant/notifications`, { headers: { 'x-user-id': buyer } })).json()).unread, 0);
  } finally {
    server.close();
  }
});

test('outbox: durable while the broker is down, published with the row id as messageId, backoff on failure', { skip }, async () => {
  const published: { key: string; messageId?: string }[] = [];
  let connected = false;
  let failNext = false;
  const rabbit = {
    get isConnected() {
      return connected;
    },
    async publish(key: string, _payload: unknown, opts: { messageId?: string }) {
      if (failNext) {
        failNext = false;
        throw new Error('channel closed');
      }
      published.push({ key, messageId: opts.messageId });
    },
  };
  const outbox = new Outbox(pool);
  const relay = new OutboxRelay({ pool, rabbit, logger });
  const id = await outbox.enqueue('assistant.handoff.requested', { ticketId: 't1' });

  assert.equal(await relay.flush(), 0, 'nothing published while disconnected');
  connected = true;
  failNext = true;
  assert.equal(await relay.flush(), 0);
  const row = (await pool.query('SELECT attempts, last_error, next_attempt_at > now() AS delayed FROM assistant_outbox WHERE id = $1', [id])).rows[0];
  assert.deepEqual(row, { attempts: 1, last_error: 'channel closed', delayed: true });

  await pool.query('UPDATE assistant_outbox SET next_attempt_at = now() WHERE id = $1', [id]);
  assert.equal(await relay.flush(), 1);
  assert.deepEqual(published, [{ key: 'assistant.handoff.requested', messageId: id }]);
  assert.equal(await relay.flush(), 0, 'published rows are not sent again');
});
