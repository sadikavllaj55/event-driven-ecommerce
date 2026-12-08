import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { ConversationNotFoundError, type ConversationStore } from '../../memory/conversationStore.ts';
import { MEMORY_KEYS, type UserMemory } from '../../memory/userMemory.ts';
import type { Outbox } from '../../events/outbox.ts';
import { HttpError } from '../middleware/errors.ts';
import type { LangfuseScorer } from '../../observability/langfuse.ts';
import type { AssistantMetrics } from '../../observability/metrics.ts';

const userOf = (userId: string | undefined) => {
  if (!userId) throw new HttpError(401, 'unauthorized', 'missing X-User-ID (requests must come through the API gateway)');
  return userId;
};
const idParam = z.object({ id: z.uuid() });

export interface ConversationRoutesDeps {
  pool: pg.Pool;
  conversations: ConversationStore;
  memory: UserMemory;
  outbox: Outbox;
  langfuse?: LangfuseScorer;
}

/** Conversation history, feedback, and opt-in memory controls (Phase 7, GDPR controls per ADR 0005). */
export function conversationsRouter(
  { pool, conversations, memory, outbox, langfuse }: ConversationRoutesDeps,
  metrics?: Pick<AssistantMetrics, 'recordFeedback'>,
): Router {
  const router = Router();

  router.get('/assistant/conversations', async (req, res) => {
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) }).parse(req.query);
    res.json({ conversations: await conversations.list(userOf(req.ctx.userId), limit) });
  });

  router.get('/assistant/conversations/:id', async (req, res) => {
    try {
      res.json(await conversations.get(userOf(req.ctx.userId), idParam.parse(req.params).id));
    } catch (err) {
      if (err instanceof ConversationNotFoundError) throw new HttpError(404, 'not_found', 'conversation not found');
      throw err;
    }
  });

  router.delete('/assistant/conversations/:id', async (req, res) => {
    if (!(await conversations.delete(userOf(req.ctx.userId), idParam.parse(req.params).id))) throw new HttpError(404, 'not_found', 'conversation not found');
    res.status(204).end();
  });

  router.delete('/assistant/conversations', async (req, res) => {
    res.json({ deleted: await conversations.deleteAll(userOf(req.ctx.userId)) });
  });

  /** 👍/👎 on an assistant message; publishes assistant.feedback.submitted through the outbox (no PII). */
  router.post('/assistant/messages/:id/feedback', async (req, res) => {
    const userId = userOf(req.ctx.userId);
    const { id } = idParam.parse(req.params);
    const body = z.object({ rating: z.enum(['up', 'down']), comment: z.string().trim().max(500).optional() }).strict().parse(req.body);
    const client = await pool.connect();
    let traceId: string | null = null;
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ conversation_id: string; intent: string | null; models: string[]; prompt_version: string | null; trace_id: string | null }>(
        `SELECT m.conversation_id, m.intent, m.models, m.prompt_version, m.trace_id FROM assistant_messages m
         JOIN assistant_conversations c ON c.id = m.conversation_id
         WHERE m.id = $1 AND m.role = 'assistant' AND c.user_id = $2`,
        [id, userId],
      );
      if (!rows[0]) throw new HttpError(404, 'not_found', 'message not found');
      const m = rows[0];
      traceId = m.trace_id;
      const rating = body.rating === 'up' ? 1 : -1;
      await client.query(
        `INSERT INTO assistant_feedback (message_id, user_id, rating, comment, intent, models, prompt_version)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (message_id) DO UPDATE SET rating = EXCLUDED.rating, comment = EXCLUDED.comment, updated_at = now()`,
        [id, userId, rating, body.comment ?? null, m.intent, m.models, m.prompt_version],
      );
      await outbox.enqueue(
        'assistant.feedback.submitted',
        { messageId: id, conversationId: m.conversation_id, rating: body.rating, hasComment: Boolean(body.comment), intent: m.intent, models: m.models, promptVersion: m.prompt_version, submittedAt: new Date().toISOString() },
        client,
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    metrics?.recordFeedback(body.rating);
    if (langfuse && traceId) {
      try {
        await langfuse.scoreFeedback({ id, traceId, rating: body.rating });
      } catch (err) {
        req.ctx.log.error({ err, messageId: id }, 'failed to link feedback to Langfuse trace');
      }
    }
    res.status(204).end();
  });

  router.get('/assistant/memory', async (req, res) => {
    const userId = userOf(req.ctx.userId);
    const [enabled, facts] = await Promise.all([memory.isEnabled(userId), memory.list(userId)]);
    res.json({ enabled, facts, availableKeys: MEMORY_KEYS });
  });

  router.put('/assistant/memory/settings', async (req, res) => {
    const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(req.body);
    await memory.setEnabled(userOf(req.ctx.userId), enabled);
    res.json({ enabled });
  });

  router.delete('/assistant/memory/:key', async (req, res) => {
    const { key } = z.object({ key: z.enum(Object.keys(MEMORY_KEYS) as [string, ...string[]]) }).parse(req.params);
    if (!(await memory.delete(userOf(req.ctx.userId), key))) throw new HttpError(404, 'not_found', 'nothing remembered for this key');
    res.status(204).end();
  });

  router.delete('/assistant/memory', async (req, res) => {
    res.json({ deleted: await memory.deleteAll(userOf(req.ctx.userId)) });
  });

  return router;
}
