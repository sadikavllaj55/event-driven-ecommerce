import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTicketAnalyzer } from '../src/support/tickets.ts';
import type { LlmGateway, LlmRequest, LlmResult } from '../src/llm/router.ts';

function result(content: string): LlmResult {
  return {
    content,
    toolCalls: [],
    model: 'router',
    usage: { promptTokens: 0, completionTokens: 0 },
    fallbackUsed: false,
    durationMs: 1,
  };
}

test('ticket analyzer uses the router with structured summary and sentiment output', async () => {
  const requests: LlmRequest[] = [];
  const llm: LlmGateway = {
    chat: async (request) => {
      requests.push(request);
      return result(JSON.stringify({ summary: 'A damaged order needs follow-up.', sentiment: 'negative' }));
    },
  };
  const analyze = createTicketAnalyzer(llm);
  const analysis = await analyze([{ role: 'user', content: 'My item arrived damaged.' }]);

  assert.deepEqual(analysis, { summary: 'A damaged order needs follow-up.', sentiment: 'negative' });
  assert.equal(requests[0].role, 'router');
  assert.equal(requests[0].task, 'support_ticket_analysis');
  assert.ok(requests[0].format);
});

test('ticket analyzer fails explicitly after invalid structured output', async () => {
  let calls = 0;
  const analyze = createTicketAnalyzer({
    chat: async () => {
      calls++;
      return result('not json');
    },
  });

  await assert.rejects(analyze([{ role: 'user', content: 'Help.' }]), /structured output.*failed validation/);
  assert.equal(calls, 2);
});
