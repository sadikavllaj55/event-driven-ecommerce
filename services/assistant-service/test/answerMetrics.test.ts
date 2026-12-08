import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LlmGateway, LlmRequest, LlmResult } from '../src/llm/router.ts';
import { evaluateAnswerSamples, parseAnswerEvalJsonl, scoreAnswer, type AnswerEvalSample } from '../src/evals/answerMetrics.ts';

const sample: AnswerEvalSample = {
  id: 'case-1',
  question: 'Can I pause a listing?',
  answer: 'Yes. You can pause your listing from My products.',
  language: 'en',
  expectedFacts: ['Paused listings are hidden from search.'],
  expectedDisposition: 'answer',
  expectedRefusal: null,
  contexts: ['Relevant source with private@example.com', 'Unrelated source', 'Paused listings are hidden from search.'],
  toolResults: [],
};

function fakeJudge(responses: string[], requests: LlmRequest[] = []): LlmGateway {
  return {
    async chat(req) {
      requests.push(req);
      const content = responses.shift();
      if (!content) throw new Error('no scripted judge response');
      return {
        content,
        toolCalls: [],
        model: 'qwen3:14b',
        usage: { promptTokens: 10, completionTokens: 10 },
        fallbackUsed: false,
        durationMs: 1,
      } satisfies LlmResult;
    },
  };
}

const judgeResult = (contextRelevance: boolean[]) => JSON.stringify({
  faithfulness: 0.9,
  answerRelevancy: 0.8,
  contextRelevance,
  tone: 1,
  languageMatch: true,
});

test('scores answer dimensions and computes ranked context precision', async () => {
  const requests: LlmRequest[] = [];
  const score = await scoreAnswer(fakeJudge([judgeResult([true, false, true])], requests), sample);
  assert.deepEqual(score, {
    id: 'case-1',
    faithfulness: 0.9,
    answerRelevancy: 0.8,
    contextPrecision: (1 + 2 / 3) / 2,
    tone: 1,
    languageMatch: 1,
    judgeModel: 'qwen3:14b',
  });
  assert.equal(requests[0].role, 'agent');
  assert.equal(requests[0].task, 'answer_eval');
  assert.equal(requests[0].options?.temperature, 0);
  assert.ok(requests[0].format);
  assert.doesNotMatch(requests[0].messages[1].content, /private@example\.com/);
  assert.match(requests[0].messages[1].content, /\[email\]/);
});

test('aggregates answer scores and excludes samples without contexts from context precision', async () => {
  const noContext = { ...sample, id: 'case-2', contexts: [] };
  const report = await evaluateAnswerSamples(fakeJudge([
    judgeResult([true, false, true]),
    judgeResult([]),
  ]), [sample, noContext]);
  assert.equal(report.sampleCount, 2);
  assert.deepEqual(report.mean, {
    faithfulness: 0.9,
    answerRelevancy: 0.8,
    contextPrecision: (1 + 2 / 3) / 2,
    tone: 1,
    languageMatch: 1,
  });
  await assert.rejects(() => evaluateAnswerSamples(fakeJudge([]), []), /at least one answer sample/);
  await assert.rejects(() => evaluateAnswerSamples(fakeJudge([]), [sample, sample]), /duplicate answer sample id/);
});

test('parses JSONL samples and reports malformed input with its line number', () => {
  const json = JSON.stringify(sample);
  assert.equal(parseAnswerEvalJsonl(`\n${json}\n`).length, 1);
  assert.throws(() => parseAnswerEvalJsonl(`${json}\nnot-json`), /line 2/);
  assert.throws(() => parseAnswerEvalJsonl(''), /contains no samples/);
});

test('rejects judge output whose context labels do not match the supplied contexts', async () => {
  await assert.rejects(
    () => scoreAnswer(fakeJudge([judgeResult([true])]), sample),
    /returned 1 context labels for 3 contexts/,
  );
});
