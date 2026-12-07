import { moderateOutput, type OutputFilter } from '../guardrails/outputFilter.ts';

// Flush at clause boundaries so redaction patterns see whole phrases while keeping TTFT low.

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
  readonly #signal?: AbortSignal;
  #moderationQueue: Promise<void> = Promise.resolve();
  #moderationError: unknown;

  constructor(opts: { emit: (text: string) => void; filter: OutputFilter; holdBackChars?: number; signal?: AbortSignal }) {
    this.#emit = opts.emit;
    this.#filter = opts.filter;
    this.#holdBackChars = opts.holdBackChars ?? 0;
    this.#holding = this.#holdBackChars > 0;
    this.#signal = opts.signal;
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
    let match: RegExpExecArray | null;
    while ((match = /[.!?,;:\n](?=\s|$)|\n/.exec(this.#pending))) {
      const cut = match.index + match[0].length;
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
  async finish(): Promise<void> {
    const rest = this.#held + this.#pending;
    this.#held = '';
    this.#pending = '';
    this.#holding = false;
    if (rest) this.#release(rest);
    await this.flush();
  }

  async flush(): Promise<void> {
    await this.#moderationQueue;
    if (this.#moderationError) throw this.#moderationError;
  }

  #release(text: string): void {
    this.#moderationQueue = this.#moderationQueue
      .then(async () => {
        if (this.#moderationError) return;
        const { text: safe, redactions, safe: allowed } = await moderateOutput(this.#filter, text, this.#signal);
        this.redactions.push(...redactions);
        if (!allowed) return;
        this.#emitted += safe;
        this.#emit(safe);
      })
      .catch((err: unknown) => {
        this.#moderationError = err;
      });
  }
}
