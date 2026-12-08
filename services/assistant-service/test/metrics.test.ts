import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AssistantMetrics } from '../src/observability/metrics.ts';

test('groups unregistered tool labels to bound Prometheus cardinality', async () => {
  const metrics = new AssistantMetrics({ toolNames: ['search_products'], ollamaQueueDepth: () => 0, ollamaUp: () => true });
  metrics.record({ type: 'tool_call', id: 'tool-1', name: 'untrusted_model_tool_name', status: 'failed' });

  const output = await metrics.metrics();
  assert.match(output, /assistant_tool_calls_total\{tool="other",status="failed"\} 1/);
  assert.doesNotMatch(output, /untrusted_model_tool_name/);
});

test('records outcomes, response latency, feedback, and moderation blocks', async () => {
  const metrics = new AssistantMetrics({ toolNames: [], ollamaQueueDepth: () => 0, ollamaUp: () => true });
  metrics.record({
    type: 'done',
    finishReason: 'error',
    intent: null,
    models: [],
    usage: { promptTokens: 0, completionTokens: 0 },
    steps: [],
    latencyMs: 9_000,
    ttftMs: null,
    cached: false,
  });
  metrics.recordFeedback('down');
  metrics.recordModerationBlock('input');

  const output = await metrics.metrics();
  assert.match(output, /assistant_requests_total\{outcome="error"\} 1/);
  assert.match(output, /assistant_response_seconds_count 1/);
  assert.match(output, /assistant_feedback_total\{rating="down"\} 1/);
  assert.match(output, /assistant_moderation_blocks_total\{stage="input"\} 1/);
  assert.match(output, /assistant_ollama_up 1/);
});
