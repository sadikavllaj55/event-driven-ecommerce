import assert from 'node:assert/strict';
import { test } from 'node:test';
import { promptfooGateFailure, summarizePromptfooReport } from '../src/evals/promptfooGate.ts';

test('accepts the configured pass-rate boundary and rejects drops below it', () => {
  const summary = summarizePromptfooReport({
    results: {
      results: [
        { gradingResult: { pass: true } },
        { gradingResult: { pass: true } },
        { gradingResult: { pass: true } },
        { gradingResult: { pass: false } },
      ],
    },
  });

  assert.deepEqual(summary, { sampleCount: 4, passedCount: 3, passRate: 0.75 });
  assert.equal(promptfooGateFailure(summary, 0.75, 4), null);
  assert.match(promptfooGateFailure({ ...summary, passedCount: 2, passRate: 0.5 }, 0.75, 4) ?? '', /below the required/);
});

test('rejects empty or incomplete Promptfoo reports', () => {
  assert.throws(() => summarizePromptfooReport({ results: [] }), /at least one result/);
  assert.match(promptfooGateFailure({ sampleCount: 3, passedCount: 3, passRate: 1 }, 0.75, 4) ?? '', /at least 4/);
});
