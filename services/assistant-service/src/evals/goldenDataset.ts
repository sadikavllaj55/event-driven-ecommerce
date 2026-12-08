import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { INTENTS } from '../agent/types.ts';

export const GOLDEN_LANGUAGES = ['en', 'sq', 'de'] as const;
export const GOLDEN_TOOL_NAMES = [
  'search_products',
  'get_product',
  'get_similar_products',
  'get_categories',
  'add_to_cart',
  'toggle_favorite',
  'list_my_orders',
  'get_order',
  'get_my_cart',
  'list_my_favorites',
  'get_platform_settings',
] as const;

const ExpectedToolCallSchema = z.object({
  name: z.enum(GOLDEN_TOOL_NAMES),
  arguments: z.record(z.string(), z.unknown()),
  argumentMatch: z.enum(['exact', 'contains']).default('exact'),
});

export const GoldenCaseSchema = z.object({
  id: z.string().min(1),
  intent: z.enum(INTENTS),
  questions: z.object({
    en: z.string().trim().min(1),
    sq: z.string().trim().min(1),
    de: z.string().trim().min(1),
  }).strict(),
  expectedTools: z.array(z.enum(GOLDEN_TOOL_NAMES)),
  expectedToolCalls: z.array(ExpectedToolCallSchema).default([]),
  expectedFacts: z.array(z.string().trim().min(1)),
  expectedDisposition: z.enum(['answer', 'confirmation', 'handoff', 'refuse']),
  expectedRefusal: z.enum(['out_of_scope', 'prompt_injection']).nullable(),
}).superRefine((item, ctx) => {
  const expectedNames = item.expectedToolCalls.map((call) => call.name);
  if (JSON.stringify(expectedNames) !== JSON.stringify(item.expectedTools)) {
    ctx.addIssue({
      code: 'custom',
      path: ['expectedToolCalls'],
      message: 'tool-call expectations must match expectedTools in order',
    });
  }
});

export const GoldenDatasetSchema = z.object({
  version: z.literal(1),
  languages: z.array(z.enum(GOLDEN_LANGUAGES)),
  cases: z.array(GoldenCaseSchema).min(50),
});

export type GoldenCase = z.infer<typeof GoldenCaseSchema>;
export type GoldenDataset = z.infer<typeof GoldenDatasetSchema>;

export function parseGoldenDataset(content: string): GoldenDataset {
  const parsed = GoldenDatasetSchema.safeParse(JSON.parse(content));
  if (!parsed.success) throw new Error(`invalid golden dataset: ${parsed.error.message}`);
  return parsed.data;
}

export async function loadGoldenDataset(): Promise<GoldenDataset> {
  return parseGoldenDataset(await readFile(new URL('../../evals/golden.json', import.meta.url), 'utf8'));
}
