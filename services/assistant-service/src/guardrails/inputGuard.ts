export interface InputGuardResult {
  blocked: boolean;
  reason?: 'empty' | 'too_long';
  /** Non-blocking signals, e.g. "prompt_injection" (the agent ignores the instruction and hardens its prompt). */
  flags: string[];
  /** Message with delimiter-spoofing tags removed. */
  sanitized: string;
}

export interface InputGuard {
  check(message: string): Promise<InputGuardResult>;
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

/** Fast heuristic guard (Phase 3). Llama Guard moderation plugs in behind the same interface in Phase 9. */
export class HeuristicInputGuard implements InputGuard {
  readonly maxChars: number;
  constructor(maxChars = 2_000) {
    this.maxChars = maxChars;
  }

  async check(message: string): Promise<InputGuardResult> {
    const sanitized = message.replace(DELIMITER_TAGS, '').trim();
    if (!sanitized) return { blocked: true, reason: 'empty', flags: [], sanitized };
    if (sanitized.length > this.maxChars) return { blocked: true, reason: 'too_long', flags: [], sanitized };
    const flags: string[] = [];
    if (INJECTION_PATTERNS.some((p) => p.test(sanitized))) flags.push('prompt_injection');
    if (sanitized !== message.trim()) flags.push('delimiter_spoofing');
    return { blocked: false, flags, sanitized };
  }
}
