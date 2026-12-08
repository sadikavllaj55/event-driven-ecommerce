import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadGoldenDataset } from './goldenDataset.ts';
import { parseToolUseJsonl, scoreToolUse } from './toolUseMetrics.ts';

const { values } = parseArgs({ options: { input: { type: 'string' } }, strict: true });
if (!values.input) throw new Error('usage: npm run tools:eval -- --input evals/tool-traces.jsonl');

const [dataset, content] = await Promise.all([
  loadGoldenDataset(),
  readFile(resolve(values.input), 'utf8'),
]);
const casesById = new Map(dataset.cases.map((item) => [item.id, item]));
const samples = parseToolUseJsonl(content);
const results = samples.map((sample) => {
  const golden = casesById.get(sample.caseId);
  if (!golden) throw new Error(`unknown golden case id: ${sample.caseId}`);
  return { ...scoreToolUse(golden, sample.actualCalls), language: sample.language };
});
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const passedCount = results.filter((result) => result.passed).length;
const report = {
  sampleCount: results.length,
  passedCount,
  passRate: passedCount / results.length,
  meanToolSelectionAccuracy: mean(results.map((result) => result.toolSelectionAccuracy)),
  meanArgumentAccuracy: mean(results.map((result) => result.argumentAccuracy)),
  unauthorizedCallCount: results.reduce((sum, result) => sum + result.unauthorizedCalls.length, 0),
  cases: results,
};
console.log(JSON.stringify(report, null, 2));
