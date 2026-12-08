import type { AgentEvent } from '../src/agent/types.ts';

type EventExamples = {
  [EventType in AgentEvent['type']]: Extract<AgentEvent, { type: EventType }>;
};

export const assistantEventContractExamples = {
  meta: {
    type: 'meta',
    conversationId: '123e4567-e89b-12d3-a456-426614174000',
    messageId: '123e4567-e89b-12d3-a456-426614174001',
    promptVersion: 'contract-test',
    schemaVersion: 1,
  },
  status: { type: 'status', message: 'Working on it' },
  token: { type: 'token', text: 'Hello' },
  tool_call: { type: 'tool_call', id: 'tool-1', name: 'search_products', status: 'started' },
  card: { type: 'card', card: { type: 'product', data: { products: [{ id: 'product-1' }] } } },
  citation: { type: 'citation', index: 0, title: 'Help', url: '/faq', snippet: 'Relevant guidance.' },
  clarify: { type: 'clarify', question: 'Which order?', options: ['Recent order'] },
  handoff: { type: 'handoff', ticketId: 'ticket-1', reason: 'Needs support' },
  revise: { type: 'revise', reason: 'ungrounded' },
  error: { type: 'error', code: 'temporary', message: 'Try again', retryable: true },
  done: {
    type: 'done',
    finishReason: 'answered',
    intent: 'chitchat',
    models: ['fake-model'],
    usage: { promptTokens: 10, completionTokens: 5 },
    steps: [{ node: 'generate', ms: 12 }],
    latencyMs: 20,
    ttftMs: 3,
    cached: false,
  },
} satisfies EventExamples;
