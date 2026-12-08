import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promptfooGateFailure, summarizePromptfooReport } from './promptfooGate.ts';

const { values } = parseArgs({
  options: {
    input: { type: 'string' },
    'min-pass-rate': { type: 'string', default: '0.75' },
    'min-samples': { type: 'string', default: '4' },
  },
  strict: true,
});
if (!values.input) throw new Error('usage: npm run prompts:gate -- --input <promptfoo-report.json>');

const minimumPassRate = Number(values['min-pass-rate']);
const minimumSamples = Number(values['min-samples']);
const report = JSON.parse(await readFile(resolve(values.input), 'utf8')) as unknown;
const summary = summarizePromptfooReport(report);
const failure = promptfooGateFailure(summary, minimumPassRate, minimumSamples);

console.log(JSON.stringify({ ...summary, minimumPassRate, minimumSamples, passed: failure === null }, null, 2));
if (failure) {
  console.error(failure);
  process.exitCode = 1;
}
