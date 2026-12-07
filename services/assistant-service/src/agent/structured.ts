import { z } from 'zod';
import type { LlmGateway, LlmRequest, LlmResult } from '../llm/router.ts';

/** Calls the model with a JSON-schema `format` and validates the result; retries once on invalid JSON. */
export async function structuredChat<S extends z.ZodType>(
  llm: LlmGateway,
  schema: S,
  req: Omit<LlmRequest, 'format' | 'onToken' | 'tools'>,
): Promise<{ data: z.infer<S>; result: LlmResult }> {
  const { $schema: _ignored, ...format } = z.toJSONSchema(schema) as Record<string, unknown>;
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await llm.chat({ ...req, format, options: { temperature: 0, ...req.options } });
    try {
      return { data: schema.parse(JSON.parse(result.content)), result };
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(`structured output for "${req.task}" failed validation`, { cause: lastError });
}
