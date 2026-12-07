import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { HttpError } from '../middleware/errors.ts';
import { money } from '../../agent/tools/marketplace.ts';

interface Row {
  id: string;
  type: string;
  order_id: string | null;
  data: { totalCents?: number | null; reason?: string | null };
  created_at: Date;
  read_at: Date | null;
}

/** English copy; the frontend localizes by `type` (Phase 11). */
export function renderNotification(r: Row) {
  const short = r.order_id ? `#${r.order_id.slice(0, 8)}` : '';
  const total = r.data.totalCents != null ? ` (${money(r.data.totalCents)})` : '';
  const copy: Record<string, { message: string; suggestedPrompt: string }> = {
    payment_failed: {
      message: `The payment for order ${short}${total} didn't go through, so the order was cancelled and you weren't charged. Want help with it?`,
      suggestedPrompt: `Why did the payment for order ${short} fail?`,
    },
    order_failed: {
      message: `An item in order ${short}${total} was no longer available, so the order was cancelled and you weren't charged. Want me to find similar items?`,
      suggestedPrompt: `Find items similar to the ones in order ${short}`,
    },
  };
  const c = copy[r.type] ?? { message: 'You have a new message from the assistant.', suggestedPrompt: '' };
  return { id: r.id, type: r.type, orderId: r.order_id, createdAt: r.created_at, read: r.read_at !== null, ...c };
}

const query = z.object({ unread: z.enum(['true', 'false']).optional(), limit: z.coerce.number().int().min(1).max(50).default(20) });

/** Proactive assistant messages created from saga events (Phase 6). */
export function notificationsRouter(pool: pg.Pool): Router {
  const router = Router();
  const userOf = (userId: string | undefined) => {
    if (!userId) throw new HttpError(401, 'unauthorized', 'missing X-User-ID (requests must come through the API gateway)');
    return userId;
  };

  router.get('/assistant/notifications', async (req, res) => {
    const userId = userOf(req.ctx.userId);
    const q = query.parse(req.query);
    const { rows } = await pool.query<Row>(
      `SELECT id, type, order_id, data, created_at, read_at FROM assistant_notifications
       WHERE user_id = $1 AND ($2::boolean IS NOT TRUE OR read_at IS NULL)
       ORDER BY created_at DESC LIMIT $3`,
      [userId, q.unread === 'true', q.limit],
    );
    const unread = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM assistant_notifications WHERE user_id = $1 AND read_at IS NULL', [userId]);
    res.json({ unread: unread.rows[0].n, notifications: rows.map(renderNotification) });
  });

  router.post('/assistant/notifications/:id/read', async (req, res) => {
    const userId = userOf(req.ctx.userId);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const r = await pool.query('UPDATE assistant_notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2', [id, userId]);
    if (r.rowCount === 0) throw new HttpError(404, 'not_found', 'notification not found');
    res.status(204).end();
  });

  return router;
}
