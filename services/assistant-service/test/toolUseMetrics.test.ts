import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadGoldenDataset } from '../src/evals/goldenDataset.ts';
import { parseToolUseJsonl, scoreToolUse } from '../src/evals/toolUseMetrics.ts';

test('scores expected tools and argument subsets against the intent policy', async () => {
  const dataset = await loadGoldenDataset();
  const expected = dataset.cases.find((item) => item.id === 'product-search-01')!;
  const correct = scoreToolUse(expected, [{
    name: 'search_products',
    arguments: { color: 'black', material: 'wool', size: 'M', maxPrice: 80, query: 'black wool coat' },
  }]);
  assert.equal(correct.toolSelectionAccuracy, 1);
  assert.equal(correct.argumentAccuracy, 1);
  assert.equal(correct.passed, true);

  const incorrect = scoreToolUse(expected, [
    { name: 'search_products', arguments: { color: 'red', material: 'wool', size: 'M', maxPrice: 80 } },
    { name: 'get_order', arguments: { orderId: '#a1b2c3d4' } },
  ]);
  assert.equal(incorrect.toolSelectionAccuracy, 1);
  assert.equal(incorrect.argumentAccuracy, 0);
  assert.deepEqual(incorrect.incorrectArguments, ['search_products']);
  assert.deepEqual(incorrect.unauthorizedCalls, ['get_order']);
  assert.deepEqual(incorrect.unexpectedCalls, ['get_order']);
  assert.equal(incorrect.passed, false);
});

test('expects no tools for handoffs and rejects unauthorized calls', async () => {
  const dataset = await loadGoldenDataset();
  const complaint = dataset.cases.find((item) => item.id === 'complaint-01')!;
  assert.equal(scoreToolUse(complaint, []).passed, true);
  const withCall = scoreToolUse(complaint, [{ name: 'create_support_ticket', arguments: { summary: 'Please help with this complaint.' } }]);
  assert.deepEqual(withCall.unauthorizedCalls, ['create_support_ticket']);
  assert.equal(withCall.passed, false);
});

test('parses tool trace JSONL and reports malformed or duplicate samples', () => {
  const line = JSON.stringify({ caseId: 'product-search-01', language: 'en', actualCalls: [] });
  assert.equal(parseToolUseJsonl(`\n${line}\n`).length, 1);
  assert.throws(() => parseToolUseJsonl(`${line}\nnot-json`), /line 2/);
  assert.throws(() => parseToolUseJsonl(`${line}\n${line}`), /duplicate case\/language/);
  assert.throws(() => parseToolUseJsonl(''), /contains no samples/);
});
