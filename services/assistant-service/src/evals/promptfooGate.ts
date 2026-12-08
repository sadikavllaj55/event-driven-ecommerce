export interface PromptfooGateSummary {
  sampleCount: number;
  passedCount: number;
  passRate: number;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function summarizePromptfooReport(report: unknown): PromptfooGateSummary {
  const reportResults = record(report)?.results;
  const results = record(reportResults)?.results ?? reportResults;
  if (!Array.isArray(results) || results.length === 0) throw new Error('Promptfoo report must contain at least one result');

  const passedCount = results.filter((result) => record(record(result)?.gradingResult)?.pass === true).length;
  return { sampleCount: results.length, passedCount, passRate: passedCount / results.length };
}

export function promptfooGateFailure(summary: PromptfooGateSummary, minimumPassRate: number, minimumSamples: number): string | null {
  if (!Number.isFinite(minimumPassRate) || minimumPassRate < 0 || minimumPassRate > 1) {
    throw new RangeError('minimum pass rate must be between 0 and 1');
  }
  if (!Number.isInteger(minimumSamples) || minimumSamples < 1) throw new RangeError('minimum sample count must be a positive integer');
  if (summary.sampleCount < minimumSamples) {
    return `Promptfoo report has ${summary.sampleCount} samples; at least ${minimumSamples} are required`;
  }
  if (summary.passRate < minimumPassRate) {
    return `Promptfoo pass rate ${(summary.passRate * 100).toFixed(1)}% is below the required ${(minimumPassRate * 100).toFixed(1)}%`;
  }
  return null;
}
