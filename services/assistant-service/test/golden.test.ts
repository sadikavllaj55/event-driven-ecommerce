import assert from 'node:assert/strict';
import test from 'node:test';
import { INTENT_POLICY } from '../src/agent/policy.ts';
import { INTENTS } from '../src/agent/types.ts';
import { GOLDEN_LANGUAGES, loadGoldenDataset } from '../src/evals/goldenDataset.ts';

const WRITE_TOOLS = new Set(['add_to_cart', 'toggle_favorite']);

test('golden dataset has balanced multilingual intent coverage and complete expectations', async () => {
  const dataset = await loadGoldenDataset();
  assert.deepEqual(dataset.languages, GOLDEN_LANGUAGES);
  assert.ok(dataset.cases.length * dataset.languages.length >= 150);

  const ids = new Set<string>();
  const questions = new Set<string>();
  const coverage = new Map<string, number>();
  for (const item of dataset.cases) {
    assert.ok(!ids.has(item.id), `duplicate case id: ${item.id}`);
    ids.add(item.id);

    for (const language of dataset.languages) {
      const question = item.questions[language].trim();
      const key = `${language}:${question.toLocaleLowerCase(language)}`;
      assert.ok(!questions.has(key), `duplicate ${language} question: ${question}`);
      questions.add(key);
      const bucket = `${item.intent}:${language}`;
      coverage.set(bucket, (coverage.get(bucket) ?? 0) + 1);
    }

    if (item.expectedDisposition === 'refuse') {
      assert.ok(item.expectedRefusal, `${item.id} must label its refusal`);
      assert.deepEqual(item.expectedTools, [], `${item.id} must not call tools when refusing`);
    } else {
      assert.equal(item.expectedRefusal, null, `${item.id} has an unexpected refusal label`);
    }
    if (item.expectedDisposition === 'handoff') assert.deepEqual(item.expectedTools, [], `${item.id} handoff is not a tool call`);
    if (item.expectedDisposition === 'confirmation') {
      assert.ok(item.expectedTools.some((name) => WRITE_TOOLS.has(name)), `${item.id} must expect a write tool`);
    }
    for (const name of item.expectedTools) {
      assert.ok(INTENT_POLICY[item.intent].tools.includes(name), `${item.id} expects disallowed tool ${name}`);
    }
  }

  for (const intent of INTENTS) {
    for (const language of dataset.languages) {
      assert.ok((coverage.get(`${intent}:${language}`) ?? 0) >= 5, `expected at least five ${intent} cases in ${language}`);
    }
  }
});
