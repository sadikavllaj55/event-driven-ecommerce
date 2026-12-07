import type { OutputFilter } from '../guardrails/outputFilter.ts';

// Flush at clause boundaries so redaction patterns see whole phrases while keeping TTFT low.
const BOUNDARY = /[.!?,;:\n](?=\s|$)|\n/g;

/**
 * Sits between the model stream and the client:
 * 1. Hold-back: while tools are available, the first `holdBackChars` are buffered. If the model
 *    then calls a tool, the buffered preamble ("Let me check…") is returned as a status instead of answer text.
 * 2. Output guard: text is released clause by clause through the output filter.
 */
export class StreamGate {
  #held = '';
  #pending = '';
  #emitted = '';
  #holding: boolean;
  readonly redactions: string[] = [];
  readonly #holdBackChars: number;
  readonly #filter: OutputFilter;
  readonly #emit: (text: string) => void;

  constructor(opts: { emit: (text: string) => void; filter: OutputFilter; holdBackChars?: number }) {
    this.#emit = opts.emit;
    this.#filter = opts.filter;
    this.#holdBackChars = opts.holdBackChars ?? 0;
    this.#holding = this.#holdBackChars > 0;
  }

  /** Text actually shown to the user (after filtering). */
  get emitted(): string {
    return this.#emitted;
  }

  push = (delta: string): void => {
    if (this.#holding) {
      this.#held += delta;
      if (this.#held.length < this.#holdBackChars) return;
      this.#holding = false;
      delta = this.#held;
      this.#held = '';
    }
    this.#pending += delta;
    let cut = -1;
    for (const m of this.#pending.matchAll(BOUNDARY)) cut = m.index + m[0].length;
    if (cut > 0) {
      this.#release(this.#pending.slice(0, cut));
      this.#pending = this.#pending.slice(cut);
    }
  };

  /** The model called a tool: drop the held preamble and return it (nothing was shown yet). */
  discardHeld(): string {
    const held = this.#held;
    this.#held = '';
    return held.trim();
  }

  /** End of stream: release everything that remains. */
  finish(): void {
    const rest = this.#held + this.#pending;
    this.#held = '';
    this.#pending = '';
    this.#holding = false;
    if (rest) this.#release(rest);
  }

  #release(text: string): void {
    const { text: safe, redactions } = this.#filter.filter(text);
    this.redactions.push(...redactions);
    if (safe) {
      this.#emitted += safe;
      this.#emit(safe);
    }
  }
}
