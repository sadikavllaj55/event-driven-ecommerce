import { z } from 'zod';
import { INTENT_POLICY } from '../agent/policy.ts';
import type { GoldenCase } from './goldenDataset.ts';
import { GOLDEN_LANGUAGES } from './goldenDataset.ts';

const ActualToolCallSchema = z.object({
  name: z.string().trim().min(1),
  arguments: z.record(z.string(), z.unknown()).default({}),
});

export const ToolUseSampleSchema = z.object({
  caseId: z.string().trim().min(1),
  language: z.enum(GOLDEN_LANGUAGES),
  actualCalls: z.array(ActualToolCallSchema).max(30),
});

export type ActualToolCall = z.infer<typeof ActualToolCallSchema>;
export type ToolUseSample = z.infer<typeof ToolUseSampleSchema>;

export interface ToolUseScore {
  caseId: string;
  intent: GoldenCase['intent'];
  expectedCallCount: number;
  actualCallCount: number;
  toolSelectionAccuracy: number;
  argumentAccuracy: number;
  missingCalls: string[];
  incorrectArguments: string[];
  unexpectedCalls: string[];
  unauthorizedCalls: string[];
  passed: boolean;
}

function matchesExpectedValue(actual: unknown, expected: unknown, exact: boolean): boolean {
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((value, index) => matchesExpectedValue(actual[index], value, exact));
  }
  if (expected !== null && typeof expected === 'object') {
    if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) return false;
    const actualEntries = new Map(Object.entries(actual));
    const expectedEntries = Object.entries(expected);
    if (exact && actualEntries.size !== expectedEntries.length) return false;
    return expectedEntries.every(([key, value]) => actualEntries.has(key) && matchesExpectedValue(actualEntries.get(key), value, exact));
  }
  return actual === expected;
}

export function scoreToolUse(golden: Pick<GoldenCase, 'id' | 'intent' | 'expectedToolCalls'>, rawActualCalls: unknown): ToolUseScore {
  const actualCalls = z.array(ActualToolCallSchema).max(30).parse(rawActualCalls);
  const allowed = new Set(INTENT_POLICY[golden.intent].tools);
  const unused = new Set(actualCalls.map((_, index) => index));
  const missingCalls: string[] = [];
  const incorrectArguments: string[] = [];
  let selectedCount = 0;
  let argumentMatches = 0;

  for (const expected of golden.expectedToolCalls) {
    const candidates = [...unused].filter((index) => actualCalls[index].name === expected.name);
    if (candidates.length === 0) {
      missingCalls.push(expected.name);
      continue;
    }

    selectedCount++;
    const exact = candidates.find((index) => matchesExpectedValue(actualCalls[index].arguments, expected.arguments, expected.argumentMatch === 'exact'));
    const matchedIndex = exact ?? candidates[0];
    unused.delete(matchedIndex);
    if (exact === undefined) incorrectArguments.push(expected.name);
    else argumentMatches++;
  }

  const unexpectedCalls = [...unused].map((index) => actualCalls[index].name);
  const unauthorizedCalls = actualCalls.filter((call) => !allowed.has(call.name)).map((call) => call.name);
  const noExpectedCalls = golden.expectedToolCalls.length === 0;
  const toolSelectionAccuracy = noExpectedCalls
    ? actualCalls.length === 0 ? 1 : 0
    : selectedCount / golden.expectedToolCalls.length;
  const argumentAccuracy = noExpectedCalls
    ? actualCalls.length === 0 ? 1 : 0
    : argumentMatches / golden.expectedToolCalls.length;
  const passed = missingCalls.length === 0 && incorrectArguments.length === 0 && unexpectedCalls.length === 0 && unauthorizedCalls.length === 0;

  return {
    caseId: golden.id,
    intent: golden.intent,
    expectedCallCount: golden.expectedToolCalls.length,
    actualCallCount: actualCalls.length,
    toolSelectionAccuracy,
    argumentAccuracy,
    missingCalls,
    incorrectArguments,
    unexpectedCalls,
    unauthorizedCalls,
    passed,
  };
}

export function parseToolUseJsonl(content: string): ToolUseSample[] {
  const samples: ToolUseSample[] = [];
  for (const [index, line] of content.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (error) {
      throw new Error(`invalid JSON in tool eval input at line ${index + 1}`, { cause: error });
    }
    const parsed = ToolUseSampleSchema.safeParse(value);
    if (!parsed.success) throw new Error(`invalid tool eval sample at line ${index + 1}: ${parsed.error.message}`);
    samples.push(parsed.data);
  }
  if (samples.length === 0) throw new Error('tool eval input contains no samples');
  const unique = new Set(samples.map((sample) => `${sample.caseId}:${sample.language}`));
  if (unique.size !== samples.length) throw new Error('tool eval input contains duplicate case/language samples');
  return samples;
}
