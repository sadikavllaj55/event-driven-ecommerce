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
import { SupportTicketConflictError, SupportTicketService } from '../src/support/tickets.ts';
import { AssistantAnalyticsService } from '../src/support/analytics.ts';
import { PromptVariantService } from '../src/support/promptVariants.ts';
import { KnowledgeManagementService } from '../src/rag/knowledgeManagement.ts';
import type { Embedder } from '../src/rag/embedder.ts';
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
  messageId, answer, intent: 'chitchat', finishReason: 'answered', toolCalls: [], citations: [], cards: [], models: ['m'], promptVersion: 'v1', latencyMs: 10, tokensIn: 5, tokensOut: 3, traceId: '0123456789abcdef0123456789abcdef',
});

test('conversations: ordered turns, PII redacted at rest, cache + Postgres fallback, owner-only access', { skip }, async () => {
  const cache = new MapCache();
  const store = new ConversationStore({ pool, cache, maxTurns: 4 });
  const user = randomUUID();
  const ctx = await store.open(user);
  const firstTurn = record('Thanks!');
  firstTurn.toolCalls = [{ name: 'lookup', args: { contact: 'lena@example.com' }, ok: true, durationMs: 2 }];
  await store.saveTurn(user, ctx, 'my email is lena@example.com, card 4111 1111 1111 1111', firstTurn);
  const savedTrace = await pool.query<{ trace_id: string }>('SELECT trace_id FROM assistant_messages WHERE id = $1', [firstTurn.messageId]);
  assert.equal(savedTrace.rows[0].trace_id, firstTurn.traceId);
  const metadata = await pool.query<{ role: string; models: string[]; prompt_version: string }>(
    'SELECT role, models, prompt_version FROM assistant_messages WHERE conversation_id = $1 ORDER BY seq LIMIT 2',
    [ctx.conversationId],
  );
  assert.deepEqual(metadata.rows, [
    { role: 'user', models: ['m'], prompt_version: 'v1' },
    { role: 'assistant', models: ['m'], prompt_version: 'v1' },
  ]);
  const audit = await pool.query<{ arguments: Record<string, string> }>('SELECT arguments FROM assistant_tool_audit WHERE message_id = $1', [firstTurn.messageId]);
  assert.deepEqual(audit.rows[0].arguments, { contact: '[email]' });
  const second = await store.open(user, ctx.conversationId);
  assert.deepEqual(second.turns[0], { role: 'user', content: 'my email is [email], card [card number]' });
  assert.deepEqual(second.turns[1], { role: 'assistant', content: 'Thanks!', finishReason: 'answered' });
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
  const linkedScores: { id: string; traceId: string; rating: 'up' | 'down' }[] = [];

  const app = createApp({
    logger,
    checks: {},
    readyTimeoutMs: 100,
    isShuttingDown: () => false,
    conversations: {
      pool,
      conversations: store,
      memory,
      outbox,
      langfuse: { scoreFeedback: async (score) => void linkedScores.push(score) },
    },
  });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = (path: string, method: string, userId: string, body?: unknown) =>
    fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', 'x-user-id': userId }, body: body ? JSON.stringify(body) : undefined });
  try {
    assert.equal((await send(`/assistant/messages/${messageId}/feedback`, 'POST', randomUUID(), { rating: 'up' })).status, 404);
    assert.equal((await send(`/assistant/messages/${messageId}/feedback`, 'POST', user, { rating: 'up' })).status, 204);
    assert.equal((await send(`/assistant/messages/${messageId}/feedback`, 'POST', user, { rating: 'down', comment: 'wrong size info' })).status, 204);
    assert.deepEqual(linkedScores.map(({ traceId, rating }) => [traceId, rating]), [
      ['0123456789abcdef0123456789abcdef', 'up'],
      ['0123456789abcdef0123456789abcdef', 'down'],
    ]);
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

test('support tickets persist atomically, redact analysis, and add claimed replies to conversation history', { skip }, async () => {
  const userId = randomUUID();
  const adminId = randomUUID();
  const conversationId = randomUUID();
  const outbox = new Outbox(pool);
  const analyzed: ChatTurn[][] = [];
  const service = new SupportTicketService({
    pool,
    outbox,
    analyze: async (turns) => {
      analyzed.push(turns);
      return { summary: 'The customer contact is lena@example.com and an item arrived damaged.', sentiment: 'negative' };
    },
    logger,
  });
  const transcript: ChatTurn[] = [
    { role: 'user', content: 'My order arrived damaged; email me at lena@example.com.' },
  ];
  const conversations = new ConversationStore({ pool, cache: new MapCache() });
  const { ticketId } = await service.requestHandoff({
    userId,
    conversationId,
    reason: 'complaint',
    intent: 'complaint',
    language: 'en',
    transcript,
  });

  assert.deepEqual(analyzed[0], [{ role: 'user', content: 'My order arrived damaged; email me at [email].' }]);
  const ticket = (await service.list('open', 10))[0];
  assert.equal(ticket.id, ticketId);
  assert.equal(ticket.analysisStatus, 'ready');
  assert.equal(ticket.summary, 'The customer contact is [email] and an item arrived damaged.');
  assert.equal(ticket.sentiment, 'negative');
  await assert.rejects(service.reply(ticketId, adminId, 'We can help.'), SupportTicketConflictError);
  await conversations.saveTurn(userId, await conversations.open(userId, conversationId), transcript[0].content, {
    ...record('A support agent will follow up.'),
    finishReason: 'handoff',
  });
  assert.deepEqual((await service.get(ticketId)).messages, [
    analyzed[0][0],
    { role: 'assistant', content: 'A support agent will follow up.' },
  ]);
  await service.claim(ticketId, adminId);
  await assert.rejects(service.claim(ticketId, randomUUID()), SupportTicketConflictError);

  await service.reply(ticketId, adminId, 'Please send a photo of the damaged item.');
  const messages = (await service.get(ticketId)).messages;
  assert.deepEqual(messages, [
    { role: 'user', content: 'My order arrived damaged; email me at [email].' },
    { role: 'assistant', content: 'A support agent will follow up.' },
    { role: 'assistant', content: 'Please send a photo of the damaged item.' },
  ]);
  await conversations.invalidate(conversationId);
  const reopened = await conversations.open(userId, conversationId);
  assert.equal(reopened.turns.at(-1)?.content, 'Please send a photo of the damaged item.');
  assert.equal((await service.resolve(ticketId)).status, 'resolved');
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM assistant_outbox WHERE routing_key = $1 AND payload->>'ticketId' = $2", ['assistant.handoff.requested', ticketId])).rows[0].n, 1);

  const analysisFailed = new SupportTicketService({
    pool,
    outbox,
    analyze: async () => {
      throw new Error('test model failure');
    },
    logger,
  });
  const failedTicket = await analysisFailed.requestHandoff({
    userId,
    conversationId: randomUUID(),
    reason: 'clarification_unresolved',
    intent: null,
    language: 'en',
    transcript,
  });
  const unavailable = (await analysisFailed.list('open', 10)).find((candidate) => candidate.id === failedTicket.ticketId);
  assert.ok(unavailable);
  assert.equal(unavailable.analysisStatus, 'failed');
  assert.equal(unavailable.summary, null);
  assert.equal(unavailable.sentiment, null);
});

test('assistant analytics aggregates outcomes, feedback, usage, and unanswered questions', { skip }, async () => {
  const userId = randomUUID();
  const conversationId = randomUUID();
  const answeredId = randomUUID();
  const handoffId = randomUUID();
  await pool.query('INSERT INTO assistant_conversations (id, user_id, message_count) VALUES ($1, $2, 2)', [conversationId, userId]);
  await pool.query(
    `INSERT INTO assistant_messages (id, conversation_id, seq, role, content, intent, finish_reason, latency_ms, tokens_in, tokens_out)
     VALUES
       ($1, $2, 1, 'assistant', 'Order status found.', 'order_status', 'answered', 100, 50, 20),
       ($3, $2, 2, 'assistant', 'I will connect you to support.', 'policy_question', 'handoff', 300, 100, 40)`,
    [answeredId, conversationId, handoffId],
  );
  await pool.query('INSERT INTO assistant_feedback (message_id, user_id, rating) VALUES ($1, $2, 1)', [answeredId, userId]);
  await pool.query(
    `INSERT INTO support_tickets
       (id, user_id, conversation_id, reason, intent, language, transcript, summary, sentiment, analysis_status)
     VALUES ($1, $2, $3, 'no_data', 'policy_question', 'en', $4, 'No matching policy was found.', 'neutral', 'ready')`,
    [randomUUID(), userId, conversationId, JSON.stringify([{ role: 'user', content: 'Can I return this jacket?' }])],
  );

  const analytics = await new AssistantAnalyticsService(pool).dashboard(7);
  assert.deepEqual(analytics.outcomes, { answered: 1, handoffs: 1, resolutionRate: 0.5, handoffRate: 0.5 });
  assert.deepEqual(analytics.csat, { positive: 1, negative: 0, responses: 1, score: 1 });
  assert.deepEqual(analytics.performance, { p50LatencyMs: 200, p95LatencyMs: 290, inputTokens: 150, outputTokens: 60 });
  assert.equal(analytics.volumeByDay.reduce((sum, day) => sum + day.count, 0), 2);
  assert.deepEqual(analytics.topUnanswered[0], { question: 'Can I return this jacket?', intent: 'policy_question', count: 1 });
});

test('admin prompt experiments persist weights and KB edits re-index, persist, and disable documents', { skip }, async () => {
  const prompts = new PromptVariantService(pool, async () => true);
  const variant = await prompts.create('integration-style', 'Answer in short paragraphs.');
  await prompts.setTraffic([
    { id: variant.id, trafficPercent: 100 },
  ]);
  assert.deepEqual(await prompts.select(randomUUID()), {
    promptVersion: 'integration-style@v1',
    instructions: 'Answer in short paragraphs.',
  });
  assert.equal((await prompts.list()).find((item) => item.id === variant.id)?.trafficPercent, 100);

  const embedder: Embedder = {
    model: 'test-embedding-model',
    embed: async (texts) => texts.map(() => Array<number>(1024).fill(0.01)),
    embedQuery: async () => Array<number>(1024).fill(0.01),
  };
  const knowledge = new KnowledgeManagementService({ pool, embedder, logger });
  const slug = `managed-${randomUUID().slice(0, 8)}`;
  const markdown = `---
title: Managed guide
lang: en
audience: all
updated_at: 2026-12-07
source: Verified admin source
---

## Overview

This is a verified test document.
`;
  const document = await knowledge.save(slug, markdown);
  assert.equal(document.markdown, markdown);
  assert.equal(document.version, 1);
  assert.equal(document.chunk_count, 1);
  assert.equal((await knowledge.setEnabled(slug, false)).enabled, false);
  assert.equal((await knowledge.get(slug)).enabled, false);
});
