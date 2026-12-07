import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANSWER_RESERVE, CONTEXT_WINDOW, TOKEN_BUDGET, estimateTokens, fitChunks, fitHistory } from '../src/memory/budget.ts';
import { agentSystemPrompt } from '../src/agent/prompts.ts';
import { UserMemory } from '../src/memory/userMemory.ts';
import { redactPII } from '../src/guardrails/pii.ts';

test('fitHistory keeps the newest turns within budget and truncates a single oversized turn', () => {
  const turns = Array.from({ length: 10 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `turn ${i} ${'x'.repeat(396)}` }));
  const kept = fitHistory(turns, 350);
  assert.deepEqual(kept.map((t) => t.content.slice(0, 6)), ['turn 7', 'turn 8', 'turn 9']);
  const huge = fitHistory([{ role: 'user', content: 'y'.repeat(10_000) }], 100);
  assert.equal(huge.length, 1);
  assert.ok(estimateTokens(huge[0].content) <= 100);
});

test('worst-case agent prompt stays within the 8k context minus the answer reserve', () => {
  const chunk = { id: 'c', title: 'Doc › Section', content: 'policy text '.repeat(200), score: 1 };
  const system = agentSystemPrompt({
    intent: 'policy_question',
    language: 'sq',
    standaloneQuery: 'q'.repeat(400),
    chunks: Array.from({ length: 10 }, () => chunk),
    hasTools: true,
    grounded: true,
    refuse: false,
    flags: ['prompt_injection'],
    revision: ['claim one', 'claim two'],
    now: new Date(),
    summary: 's'.repeat(10_000),
    memory: Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`key ${i}`, 'v'.repeat(60)])),
  });
  assert.ok(fitChunks(Array.from({ length: 10 }, () => chunk)).length < 10, 'chunks are cut to the context budget');
  const total = estimateTokens(system) + TOKEN_BUDGET.history + TOKEN_BUDGET.toolResults + TOKEN_BUDGET.userMessage;
  assert.ok(total <= CONTEXT_WINDOW - ANSWER_RESERVE, `prompt budget ${total} exceeds ${CONTEXT_WINDOW - ANSWER_RESERVE}`);
});

test('preference extraction only runs on messages that look like preferences (en/sq/de)', () => {
  for (const m of ['I wear size M', 'my budget is 50 euros', 'I love Zara', 'zakonisht marr madhësi 42', 'Ich trage Größe L']) assert.ok(UserMemory.mayContainPreference(m), m);
  for (const m of ['where is my order?', 'hi', 'how do returns work?']) assert.ok(!UserMemory.mayContainPreference(m), m);
});

test('redactPII masks contact and payment data but keeps ids and dates', () => {
  const r = redactPII('Order a1b2c3d4-1234-5678-9abc-def012345678 on 2026-12-01, mail me at lena@example.com or +383 44 123 456, card 4111 1111 1111 1111');
  assert.equal(r.text, 'Order a1b2c3d4-1234-5678-9abc-def012345678 on 2026-12-01, mail me at [email] or [phone], card [card number]');
  assert.deepEqual(r.found.sort(), ['card_number', 'email', 'phone']);
});
