import { z } from 'zod';
import type pg from 'pg';
import type { EventConsumer } from '../consumer.ts';

const orderCreated = z.object({
  id: z.uuid(),
  buyer_id: z.uuid(),
  status: z.string(),
  total_cents: z.number().int(),
  items: z.array(z.object({ product_id: z.string(), quantity: z.number().int(), price_cents: z.number().int() })).nullable().default([]),
  created_at: z.string(),
});
const sagaResult = z.object({ order_id: z.uuid(), success: z.boolean().optional(), amount: z.number().optional(), reason: z.string().optional() });

const STATUS_BY_KEY: Record<string, string> = {
  'stock.reserved': 'stock_reserved',
  'stock.failed': 'failed',
  'payment.succeeded': 'paid',
  'payment.failed': 'payment_failed',
};
/** Saga progress; terminal states never regress when events arrive late or out of order. */
const RANK: Record<string, number> = { pending: 0, stock_reserved: 1, paid: 2, failed: 2, payment_failed: 2 };
export const nextStatus = (current: string | undefined, incoming: string) =>
  current !== undefined && (RANK[current] ?? 0) >= (RANK[incoming] ?? 0) ? current : incoming;

const NOTIFY: Record<string, string> = { failed: 'order_failed', payment_failed: 'payment_failed' };

async function upsert(
  tx: pg.PoolClient,
  orderId: string,
  incoming: { status: string; buyer_id?: string; total_cents?: number; items?: unknown; created_at?: string; reason?: string },
): Promise<void> {
  const { rows } = await tx.query<{ status: string }>('SELECT status FROM assistant_order_projection WHERE order_id = $1 FOR UPDATE', [orderId]);
  const status = nextStatus(rows[0]?.status, incoming.status);
  await tx.query(
    `INSERT INTO assistant_order_projection (order_id, buyer_id, status, total_cents, items, reason, created_at)
     VALUES ($1, $2, $3, $4, COALESCE($5, '[]'::jsonb), $6, $7)
     ON CONFLICT (order_id) DO UPDATE SET
       buyer_id = COALESCE(EXCLUDED.buyer_id, assistant_order_projection.buyer_id),
       status = $3,
       total_cents = COALESCE(EXCLUDED.total_cents, assistant_order_projection.total_cents),
       items = CASE WHEN $5::jsonb IS NULL THEN assistant_order_projection.items ELSE EXCLUDED.items END,
       reason = COALESCE(EXCLUDED.reason, assistant_order_projection.reason),
       created_at = COALESCE(EXCLUDED.created_at, assistant_order_projection.created_at),
       updated_at = now()`,
    [orderId, incoming.buyer_id ?? null, status, incoming.total_cents ?? null, incoming.items === undefined ? null : JSON.stringify(incoming.items), incoming.reason ?? null, incoming.created_at ?? null],
  );
  // A failure is announced once the buyer is known, whichever event arrives last.
  await tx.query(
    `INSERT INTO assistant_notifications (user_id, type, order_id, data)
     SELECT buyer_id, $2, order_id, jsonb_build_object('totalCents', total_cents, 'reason', reason)
     FROM assistant_order_projection WHERE order_id = $1 AND buyer_id IS NOT NULL AND $2::text IS NOT NULL
     ON CONFLICT (type, order_id) DO NOTHING`,
    [orderId, NOTIFY[status] ?? null],
  );
}

/** Order saga read model + proactive notifications. */
export function registerOrderHandlers(consumer: EventConsumer): void {
  consumer.on('order.created', async (event, _meta, tx) => {
    const o = orderCreated.parse(event);
    await upsert(tx, o.id, { status: o.status, buyer_id: o.buyer_id, total_cents: o.total_cents, items: o.items, created_at: o.created_at });
  });
  for (const [key, status] of Object.entries(STATUS_BY_KEY)) {
    consumer.on(key, async (event, _meta, tx) => {
      const r = sagaResult.parse(event);
      await upsert(tx, r.order_id, { status, reason: r.reason });
    });
  }
}
