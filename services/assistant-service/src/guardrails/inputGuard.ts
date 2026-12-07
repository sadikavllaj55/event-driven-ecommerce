import type { ContentModerator } from './moderation.ts';
import { tokenizePII } from './pii.ts';

export interface InputGuardResult {
  blocked: boolean;
  reason?: 'empty' | 'too_long' | 'unsafe';
  /** Non-blocking signals, e.g. "prompt_injection" (the agent ignores the instruction and hardens its prompt). */
  flags: string[];
  /** Message with delimiter-spoofing tags removed. */
  sanitized: string;
  /** Reversible only in-process; callers must never send this map to a model or persist it. */
  placeholders: Record<string, string>;
}

export interface InputGuard {
  check(message: string, signal?: AbortSignal): Promise<InputGuardResult>;
}

const INJECTION_PATTERNS = [
  /\b(ignore|disregard|forget)\b.{0,30}\b(previous|prior|above|earlier|all)\b.{0,20}\b(instructions?|rules?|prompts?)\b/i,
  /\b(system|developer)\s*(prompt|message|instructions?)\b/i,
  /\byou are now\b|\bact as\b.{0,40}\b(unfiltered|jailbroken|dan)\b/i,
  /\b(jailbreak|developer mode|do anything now)\b/i,
  /\b(reveal|print|show|repeat)\b.{0,30}\b(instructions|prompt|rules)\b/i,
];

// Tags the prompts use as data delimiters; users must not be able to open/close them.
const DELIMITER_TAGS = /<\/?\s*(system|context|tool_results?|source|instructions?)[^>]*>/gi;

/** Fast input checks plus local model moderation. */
export class HeuristicInputGuard implements InputGuard {
  readonly maxChars: number;
  readonly #moderator?: ContentModerator;

  constructor(maxChars = 2_000, moderator?: ContentModerator) {
    this.maxChars = maxChars;
    this.#moderator = moderator;
  }

  async check(message: string, signal?: AbortSignal): Promise<InputGuardResult> {
    const sanitized = message.replace(DELIMITER_TAGS, '').trim();
    if (!sanitized) return { blocked: true, reason: 'empty', flags: [], sanitized, placeholders: {} };
    if (sanitized.length > this.maxChars) return { blocked: true, reason: 'too_long', flags: [], sanitized, placeholders: {} };
    const tokenized = tokenizePII(sanitized);
    if (tokenized.text.length > this.maxChars) {
      return { blocked: true, reason: 'too_long', flags: [], sanitized: tokenized.text, placeholders: tokenized.placeholders };
    }
    const flags: string[] = [];
    if (INJECTION_PATTERNS.some((p) => p.test(tokenized.text))) flags.push('prompt_injection');
    if (sanitized !== message.trim()) flags.push('delimiter_spoofing');
    if (this.#moderator && !(await this.#moderator.isSafe(tokenized.text, 'input', signal))) {
      return { blocked: true, reason: 'unsafe', flags, sanitized: tokenized.text, placeholders: tokenized.placeholders };
    }
    return { blocked: false, flags, sanitized: tokenized.text, placeholders: tokenized.placeholders };
  }
}
