// Postgres integration tests for conversations, feedback and memory (run with TEST_DATABASE_URL).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { runMigrations } from '../src/infra/migrations.ts';
import { ConversationNotFoundError, ConversationStore, type ShortTermCache, type AssistantTurnRecord } from '../src/memory/conversationStore.ts';
import { UserMemory } from '../src/memory/userMemory.ts';
import { Outbox } from '../src/events/outbox.ts';
import { createApp } from '../src/api/server.ts';
import type { ChatTurn } from '../src/agent/types.ts';
import { FakeLlm, logger } from './helpers/fakes.ts';

const url = process.env.TEST_DATABASE_URL;
const skip = !url && 'set TEST_DATABASE_URL to run Postgres integration tests';
const schema = `test_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
let pool: pg.Pool;

class MapCache implements ShortTermCache {
  readonly map = new Map<string, { summary: string; turns: ChatTurn[] }>();
  async get(id: string) {
    return this.map.get(id) ?? null;
  }
  async set(id: string, v: { summary: string; turns: ChatTurn[] }) {
    this.map.set(id, v);
  }
  async delete(id: string) {
    this.map.delete(id);
  }
}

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

const record = (answer: string, messageId = randomUUID()): AssistantTurnRecord => ({
  messageId, answer, intent: 'chitchat', finishReason: 'answered', toolCalls: [], citations: [], cards: [], models: ['m'], promptVersion: 'v1', latencyMs: 10, tokensIn: 5, tokensOut: 3,
});

test('conversations: ordered turns, PII redacted at rest, cache + Postgres fallback, owner-only access', { skip }, async () => {
  const cache = new MapCache();
  const store = new ConversationStore({ pool, cache, maxTurns: 4 });
  const user = randomUUID();
  const ctx = await store.open(user);
  const firstTurn = record('Thanks!');
  firstTurn.toolCalls = [{ name: 'lookup', args: { contact: 'lena@example.com' }, ok: true, durationMs: 2 }];
  await store.saveTurn(user, ctx, 'my email is lena@example.com, card 4111 1111 1111 1111', firstTurn);
  const audit = await pool.query<{ arguments: Record<string, string> }>('SELECT arguments FROM assistant_tool_audit WHERE message_id = $1', [firstTurn.messageId]);
  assert.deepEqual(audit.rows[0].arguments, { contact: '[email]' });
  const second = await store.open(user, ctx.conversationId);
  assert.deepEqual(second.turns[0], { role: 'user', content: 'my email is [email], card [card number]' });
  await store.saveTurn(user, second, 'second question', record('second answer'));
  await store.saveTurn(user, await store.open(user, ctx.conversationId), 'third question', record('third answer'));

  cache.map.clear(); // simulate Redis expiry: falls back to Postgres, newest 4 turns
  const fromDb = await store.open(user, ctx.conversationId);
  assert.deepEqual(fromDb.turns.map((t) => t.content), ['second question', 'second answer', 'third question', 'third answer']);

  const { rows } = await pool.query('SELECT seq, role FROM assistant_messages WHERE conversation_id = $1 ORDER BY seq', [ctx.conversationId]);
  assert.deepEqual(rows.map((r) => `${r.seq}${r.role[0]}`), ['1u', '2a', '3u', '4a', '5u', '6a']);
  await assert.rejects(store.open(randomUUID(), ctx.conversationId), ConversationNotFoundError);
  assert.equal((await store.list(user))[0].messageCount, 6);
  await store.delete(user, ctx.conversationId);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM assistant_tool_audit WHERE message_id = $1', [firstTurn.messageId])).rows[0].n, 0);
});

test('rolling summarization folds older turns once history exceeds the budget', { skip }, async () => {
  const cache = new MapCache();
  const store = new ConversationStore({ pool, cache });
  const user = randomUUID();
  let ctx = await store.open(user);
  for (let i = 0; i < 6; i++) {
    await store.saveTurn(user, ctx, `question ${i} ${'detail '.repeat(150)}`, record(`answer ${i} ${'info '.repeat(150)}`));
    ctx = await store.open(user, ctx.conversationId);
  }
  const seen: ChatTurn[][] = [];
  assert.equal(await store.maybeSummarize(ctx.conversationId, async (_prev, turns) => (seen.push(turns), 'User asked six detailed questions.')), true);
  const after = await store.open(user, ctx.conversationId);
  assert.equal(after.summary, 'User asked six detailed questions.');
  assert.ok(seen[0][0].content.startsWith('question 0'), 'oldest turns are summarized');
  assert.ok(after.turns.length < 12 && after.turns.at(-1)!.content.startsWith('answer 5'), 'newest turns stay verbatim');
  assert.equal(await store.maybeSummarize(ctx.conversationId, async () => 'unused'), false, 'within budget now');
});

test('feedback is owner-only, upserted, and emits an outbox event without PII; delete removes history', { skip }, async () => {
  const store = new ConversationStore({ pool, cache: new MapCache() });
  const memory = new UserMemory(pool);
  const outbox = new Outbox(pool);
  const user = randomUUID();
  const ctx = await store.open(user);
  const messageId = randomUUID();
  await store.saveTurn(user, ctx, 'hello', record('Hi there', messageId));

  const app = createApp({ logger, checks: {}, readyTimeoutMs: 100, isShuttingDown: () => false, conversations: { pool, conversations: store, memory, outbox } });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = (path: string, method: string, userId: string, body?: unknown) =>
    fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', 'x-user-id': userId }, body: body ? JSON.stringify(body) : undefined });
  try {
    assert.equal((await send(`/assistant/messages/${messageId}/feedback`, 'POST', randomUUID(), { rating: 'up' })).status, 404);
    assert.equal((await send(`/assistant/messages/${messageId}/feedback`, 'POST', user, { rating: 'up' })).status, 204);
    assert.equal((await send(`/assistant/messages/${messageId}/feedback`, 'POST', user, { rating: 'down', comment: 'wrong size info' })).status, 204);
    const conv = await (await send(`/assistant/conversations/${ctx.conversationId}`, 'GET', user)).json();
    assert.equal(conv.messages[1].feedback, 'down');
    const events = (await pool.query(`SELECT payload FROM assistant_outbox WHERE routing_key = 'assistant.feedback.submitted' AND payload->>'messageId' = $1`, [messageId])).rows;
    assert.equal(events.length, 2);
    assert.equal(events[1].payload.hasComment, true);
    assert.ok(!JSON.stringify(events[1].payload).includes('wrong size info'), 'comment text is not published');

    assert.equal((await send(`/assistant/conversations/${ctx.conversationId}`, 'GET', randomUUID())).status, 404);
    assert.equal((await send(`/assistant/conversations/${ctx.conversationId}`, 'DELETE', user)).status, 204);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM assistant_messages WHERE conversation_id = $1', [ctx.conversationId])).rows[0].n, 0);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM assistant_feedback WHERE message_id = $1', [messageId])).rows[0].n, 1, 'feedback outlives the message');
  } finally {
    server.close();
  }
});

test('long-term memory is opt-in, learns only whitelisted facts, and is fully deletable', { skip }, async () => {
  const memory = new UserMemory(pool);
  const user = randomUUID();
  const llm = new FakeLlm(() => JSON.stringify({ facts: [{ key: 'clothing_size', value: 'M' }, { key: 'favorite_brands', value: 'Zara' }] }));
  assert.equal(await memory.learn(user, randomUUID(), 'I wear size M and love Zara', llm), 0, 'off by default');
  assert.equal(llm.calls.length, 0);

  await memory.setEnabled(user, true);
  assert.equal(await memory.learn(user, randomUUID(), 'where is my order?', llm), 0, 'non-preference messages skip the LLM');
  assert.equal(await memory.learn(user, randomUUID(), 'I wear size M and love Zara', llm), 2);
  assert.deepEqual(await memory.factsFor(user), { 'Clothing size': 'M', 'Favorite brands': 'Zara' });

  assert.equal(await memory.delete(user, 'clothing_size'), true);
  assert.deepEqual(Object.keys(await memory.factsFor(user)), ['Favorite brands']);
  await memory.setEnabled(user, false);
  assert.deepEqual(await memory.list(user), [], 'turning memory off deletes stored facts');
});

test('retention purge removes old conversations and unlinks old feedback', { skip }, async () => {
  const store = new ConversationStore({ pool, cache: new MapCache() });
  const user = randomUUID();
  const ctx = await store.open(user);
  const messageId = randomUUID();
  await store.saveTurn(user, ctx, 'old chat', record('old answer', messageId));
  await pool.query(`UPDATE assistant_conversations SET updated_at = now() - interval '91 days' WHERE id = $1`, [ctx.conversationId]);
  await pool.query(`INSERT INTO assistant_feedback (message_id, user_id, rating, created_at) VALUES ($1, $2, 1, now() - interval '91 days')`, [messageId, user]);
  const r = await store.purgeExpired();
  assert.ok(r.conversations >= 1 && r.feedbackUnlinked >= 1);
  assert.equal((await pool.query('SELECT user_id FROM assistant_feedback WHERE message_id = $1', [messageId])).rows[0].user_id, null);
});
