import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { Redis } from 'ioredis';
import type { ChatTurn, FinishReason } from '../agent/types.ts';
import { redactPII } from '../guardrails/pii.ts';
import { estimateTokens, TOKEN_BUDGET } from './budget.ts';

export class ConversationNotFoundError extends Error {}

export interface ConversationContext {
  conversationId: string;
  isNew: boolean;
  /** Rolling summary of turns older than `turns`. */
  summary: string;
  /** Recent turns not covered by the summary (oldest first). */
  turns: ChatTurn[];
}

export interface AssistantTurnRecord {
  messageId: string;
  answer: string;
  intent: string | null;
  finishReason: FinishReason;
  toolCalls: { name: string; args: unknown; ok: boolean; durationMs: number }[];
  citations: unknown[];
  cards: unknown[];
  models: string[];
  promptVersion: string;
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
  traceId?: string | null;
}

/** Short-term memory: recent turns per conversation (Redis, 24 h TTL); Postgres is the source of truth. */
export interface ShortTermCache {
  get(conversationId: string): Promise<{ summary: string; turns: ChatTurn[] } | null>;
  set(conversationId: string, value: { summary: string; turns: ChatTurn[] }): Promise<void>;
  delete(conversationId: string): Promise<void>;
}

export class RedisShortTermCache implements ShortTermCache {
  readonly #redis: Redis;
  readonly #ttlSeconds: number;
  constructor(redis: Redis, ttlSeconds = 24 * 3600) {
    this.#redis = redis;
    this.#ttlSeconds = ttlSeconds;
  }
  #key = (id: string) => `assistant:conv:${id}`;
  async get(id: string) {
    const raw = await this.#redis.get(this.#key(id)).catch(() => null);
    return raw ? (JSON.parse(raw) as { summary: string; turns: ChatTurn[] }) : null;
  }
  async set(id: string, value: { summary: string; turns: ChatTurn[] }) {
    await this.#redis.set(this.#key(id), JSON.stringify(value), 'EX', this.#ttlSeconds).catch(() => {});
  }
  async delete(id: string) {
    await this.#redis.del(this.#key(id)).catch(() => {});
  }
}

export interface ConversationStoreOptions {
  pool: pg.Pool;
  cache: ShortTermCache;
  /** Max recent turns kept in the short-term cache / loaded from Postgres. */
  maxTurns?: number;
}

/**
 * Conversations and messages (PII-redacted, ADR 0005). The server owns history: clients only send
 * a conversation id, so they can't inject fabricated assistant turns into the model's context.
 */
export class ConversationStore {
  readonly #pool: pg.Pool;
  readonly #cache: ShortTermCache;
  readonly #maxTurns: number;

  constructor(opts: ConversationStoreOptions) {
    this.#pool = opts.pool;
    this.#cache = opts.cache;
    this.#maxTurns = opts.maxTurns ?? 20;
  }

  async invalidate(conversationId: string): Promise<void> {
    await this.#cache.delete(conversationId);
  }

  /** Loads (or starts) a conversation for this user; someone else's id is reported as not found. */
  async open(userId: string, conversationId?: string): Promise<ConversationContext> {
    if (!conversationId) return { conversationId: randomUUID(), isNew: true, summary: '', turns: [] };
    const { rows } = await this.#pool.query<{ user_id: string; summary: string; summary_upto: number }>(
      'SELECT user_id, summary, summary_upto FROM assistant_conversations WHERE id = $1',
      [conversationId],
    );
    if (!rows[0] || rows[0].user_id !== userId) throw new ConversationNotFoundError('conversation not found');
    const cached = await this.#cache.get(conversationId);
    if (cached) return { conversationId, isNew: false, ...cached };
    const context = { summary: rows[0].summary, turns: await this.#recentTurns(conversationId, rows[0].summary_upto) };
    await this.#cache.set(conversationId, context);
    return { conversationId, isNew: false, ...context };
  }

  async #recentTurns(conversationId: string, after: number): Promise<ChatTurn[]> {
    const { rows } = await this.#pool.query<ChatTurn>(
      `SELECT role, content, finish_reason AS "finishReason" FROM (
         SELECT role, content, finish_reason, seq FROM assistant_messages WHERE conversation_id = $1 AND seq > $2 ORDER BY seq DESC LIMIT $3
       ) t ORDER BY seq`,
      [conversationId, after, this.#maxTurns],
    );
    return rows;
  }

  /** Persists the user message and the assistant answer atomically, then refreshes the short-term cache. */
  async saveTurn(userId: string, ctx: ConversationContext, userMessage: string, a: AssistantTurnRecord): Promise<{ userMessageId: string }> {
    const userText = redactPII(userMessage).text;
    const userMessageId = randomUUID();
    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO assistant_conversations (id, user_id, title) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`,
        [ctx.conversationId, userId, userText.slice(0, 80)],
      );
      const { rows } = await client.query<{ message_count: number; user_id: string }>(
        'SELECT message_count, user_id FROM assistant_conversations WHERE id = $1 FOR UPDATE',
        [ctx.conversationId],
      );
      if (rows[0].user_id !== userId) throw new ConversationNotFoundError('conversation not found');
      const seq = rows[0].message_count;
      const toolCalls = a.toolCalls.map((call) => ({
        ...call,
        args: JSON.parse(redactPII(JSON.stringify(call.args)).text) as unknown,
      }));
      await client.query(
        'INSERT INTO assistant_messages (id, conversation_id, seq, role, content, models, prompt_version) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [userMessageId, ctx.conversationId, seq + 1, 'user', userText, a.models, a.promptVersion],
      );
      await client.query(
        `INSERT INTO assistant_messages (id, conversation_id, seq, role, content, intent, finish_reason, tool_calls, citations, cards,
           models, prompt_version, latency_ms, tokens_in, tokens_out, trace_id)
         VALUES ($1, $2, $3, 'assistant', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          a.messageId,
          ctx.conversationId,
          seq + 2,
          redactPII(a.answer).text,
          a.intent,
          a.finishReason,
          JSON.stringify(toolCalls),
          JSON.stringify(a.citations),
          JSON.stringify(a.cards),
          a.models,
          a.promptVersion,
          a.latencyMs,
          a.tokensIn,
          a.tokensOut,
          a.traceId ?? null,
        ],
      );
      for (const [callIndex, call] of toolCalls.entries()) {
        await client.query(
          `INSERT INTO assistant_tool_audit (user_id, conversation_id, message_id, call_index, tool_name, arguments, succeeded, duration_ms)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [userId, ctx.conversationId, a.messageId, callIndex, call.name, JSON.stringify(call.args), call.ok, call.durationMs],
        );
      }
      await client.query('UPDATE assistant_conversations SET message_count = $2, updated_at = now() WHERE id = $1', [ctx.conversationId, seq + 2]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    const turns = [
      ...ctx.turns,
      { role: 'user' as const, content: userText },
      { role: 'assistant' as const, content: a.answer, finishReason: a.finishReason },
    ].slice(-this.#maxTurns);
    await this.#cache.set(ctx.conversationId, { summary: ctx.summary, turns });
    return { userMessageId };
  }

  /**
   * Rolling summarization: when unsummarized turns exceed the history budget, the oldest ones are folded
   * into the summary (newest ~60 % of the budget stays verbatim). Runs after the response, off the hot path.
   */
  async maybeSummarize(conversationId: string, summarize: (previous: string, turns: ChatTurn[]) => Promise<string>): Promise<boolean> {
    const { rows } = await this.#pool.query<{ summary: string; summary_upto: number }>(
      'SELECT summary, summary_upto FROM assistant_conversations WHERE id = $1',
      [conversationId],
    );
    if (!rows[0]) return false;
    const messages = (
      await this.#pool.query<ChatTurn & { seq: number }>(
        'SELECT seq, role, content FROM assistant_messages WHERE conversation_id = $1 AND seq > $2 ORDER BY seq',
        [conversationId, rows[0].summary_upto],
      )
    ).rows;
    const total = messages.reduce((n, m) => n + estimateTokens(m.content) + 4, 0);
    if (total <= TOKEN_BUDGET.history) return false;

    let keepTokens = 0;
    let split = messages.length;
    while (split > 0 && keepTokens + estimateTokens(messages[split - 1].content) + 4 <= TOKEN_BUDGET.history * 0.6) {
      split--;
      keepTokens += estimateTokens(messages[split].content) + 4;
    }
    const older = messages.slice(0, Math.max(split, 1));
    const summary = await summarize(rows[0].summary, older.map(({ role, content }) => ({ role, content })));
    // Optimistic concurrency: only apply if nobody summarized in the meantime.
    const updated = await this.#pool.query(
      'UPDATE assistant_conversations SET summary = $2, summary_upto = $3 WHERE id = $1 AND summary_upto = $4',
      [conversationId, redactPII(summary).text, older.at(-1)!.seq, rows[0].summary_upto],
    );
    if (updated.rowCount) await this.#cache.delete(conversationId);
    return Boolean(updated.rowCount);
  }

  async list(userId: string, limit = 20) {
    const { rows } = await this.#pool.query(
      `SELECT c.id, c.title, c.message_count AS "messageCount", c.created_at AS "createdAt", c.updated_at AS "updatedAt",
              (SELECT left(content, 120) FROM assistant_messages m WHERE m.conversation_id = c.id ORDER BY seq DESC LIMIT 1) AS "lastMessage"
       FROM assistant_conversations c WHERE c.user_id = $1 ORDER BY c.updated_at DESC LIMIT $2`,
      [userId, limit],
    );
    return rows;
  }

  async get(userId: string, conversationId: string) {
    const conv = await this.#pool.query(
      'SELECT id, title, created_at AS "createdAt", updated_at AS "updatedAt" FROM assistant_conversations WHERE id = $1 AND user_id = $2',
      [conversationId, userId],
    );
    if (!conv.rows[0]) throw new ConversationNotFoundError('conversation not found');
    const { rows } = await this.#pool.query(
      `SELECT m.id, m.role, m.content, m.intent, m.finish_reason AS "finishReason", m.citations, m.cards, m.created_at AS "createdAt",
              CASE f.rating WHEN 1 THEN 'up' WHEN -1 THEN 'down' END AS feedback
       FROM assistant_messages m LEFT JOIN assistant_feedback f ON f.message_id = m.id
       WHERE m.conversation_id = $1 ORDER BY m.seq`,
      [conversationId],
    );
    return { ...conv.rows[0], messages: rows };
  }

  async delete(userId: string, conversationId: string): Promise<boolean> {
    const r = await this.#pool.query('DELETE FROM assistant_conversations WHERE id = $1 AND user_id = $2', [conversationId, userId]);
    await this.#cache.delete(conversationId);
    return Boolean(r.rowCount);
  }

  async deleteAll(userId: string): Promise<number> {
    const { rows } = await this.#pool.query<{ id: string }>('DELETE FROM assistant_conversations WHERE user_id = $1 RETURNING id', [userId]);
    await Promise.all(rows.map((r) => this.#cache.delete(r.id)));
    return rows.length;
  }

  /** Retention (ADR 0005): conversations 90 days; feedback unlinked from users after 90 days, deleted after 12 months. */
  async purgeExpired(): Promise<{ conversations: number; feedbackUnlinked: number; feedbackDeleted: number }> {
    const c = await this.#pool.query(`DELETE FROM assistant_conversations WHERE updated_at < now() - interval '90 days'`);
    const u = await this.#pool.query(`UPDATE assistant_feedback SET user_id = NULL WHERE user_id IS NOT NULL AND created_at < now() - interval '90 days'`);
    const d = await this.#pool.query(`DELETE FROM assistant_feedback WHERE created_at < now() - interval '12 months'`);
    return { conversations: c.rowCount ?? 0, feedbackUnlinked: u.rowCount ?? 0, feedbackDeleted: d.rowCount ?? 0 };
  }
}
