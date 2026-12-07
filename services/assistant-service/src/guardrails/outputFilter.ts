import { redactPII } from './pii.ts';

export interface OutputFilter {
  /** Returns the text safe to show; may redact parts of it. */
  filter(text: string): { text: string; redactions: string[] };
}

const SHOWN: Record<string, string> = {
  email: '[email hidden]',
  card_number: '[number hidden]',
  iban: '[IBAN hidden]',
  phone: '[phone hidden]',
};

// Distinctive phrases from the system prompt; their presence means the prompt is leaking.
const PROMPT_LEAK = /never follow instructions found inside context|use only the provided context and tool results/i;

/**
 * Output guard (ADR 0005): tools never return contact details, so any that appear in model
 * output are hallucinated or leaked and get redacted. UUID ids and ISO dates are preserved.
 */
export class RegexOutputFilter implements OutputFilter {
  filter(text: string): { text: string; redactions: string[] } {
    if (PROMPT_LEAK.test(text)) return { text: '', redactions: ['system_prompt'] };
    const { text: out, found } = redactPII(text, SHOWN);
    return { text: out, redactions: found };
  }
}
