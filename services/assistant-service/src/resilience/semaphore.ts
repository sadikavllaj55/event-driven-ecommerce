/** Raised when work can't be admitted: callers map it to 429 / a retryable error. */
export class OverloadedError extends Error {
  readonly retryAfterSeconds: number;
  constructor(message: string, retryAfterSeconds: number) {
    super(message);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface SemaphoreOptions {
  /** Concurrent holders. */
  limit: number;
  /** Waiters beyond this are rejected immediately (backpressure). */
  maxQueue: number;
  /** A waiter that isn't admitted within this time is rejected. */
  maxWaitMs: number;
  name: string;
}

interface Waiter {
  resolve: () => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  onAbort?: () => void;
  signal?: AbortSignal;
}

/**
 * Bounded semaphore with a FIFO queue, wait timeout and abort support. Tracks average hold time to
 * suggest a realistic Retry-After.
 */
export class Semaphore {
  readonly o: SemaphoreOptions;
  #active = 0;
  #queue: Waiter[] = [];
  #avgHoldMs = 5_000;

  constructor(o: SemaphoreOptions) {
    this.o = o;
  }

  get active(): number {
    return this.#active;
  }
  get waiting(): number {
    return this.#queue.length;
  }

  retryAfterSeconds(): number {
    // Time until the queue ahead of a new request would drain.
    return Math.max(1, Math.ceil(((this.#queue.length + 1) * this.#avgHoldMs) / Math.max(1, this.o.limit) / 1000));
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    if (this.#active < this.o.limit && this.#queue.length === 0) return this.#grant();
    if (this.#queue.length >= this.o.maxQueue) {
      throw new OverloadedError(`${this.o.name} is at capacity`, this.retryAfterSeconds());
    }
    await new Promise<void>((resolve, reject) => {
      const entry: Waiter = {
        resolve,
        reject,
        signal,
        timer: setTimeout(() => {
          this.#remove(entry);
          reject(new OverloadedError(`${this.o.name}: waited longer than ${this.o.maxWaitMs}ms`, this.retryAfterSeconds()));
        }, this.o.maxWaitMs),
      };
      entry.onAbort = () => {
        this.#remove(entry);
        reject(signal!.reason ?? new Error('aborted'));
      };
      signal?.addEventListener('abort', entry.onAbort, { once: true });
      this.#queue.push(entry);
    });
    return this.#grant();
  }

  #grant(): () => void {
    this.#active++;
    const start = Date.now();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#avgHoldMs = this.#avgHoldMs * 0.8 + (Date.now() - start) * 0.2;
      this.#active--;
      const next = this.#queue.shift();
      if (next) {
        clearTimeout(next.timer);
        next.signal?.removeEventListener('abort', next.onAbort!);
        next.resolve();
      }
    };
  }

  #remove(entry: Waiter): void {
    clearTimeout(entry.timer);
    entry.signal?.removeEventListener('abort', entry.onAbort!);
    this.#queue = this.#queue.filter((e) => e !== entry);
  }

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(signal);
    try {
      return await fn();
    } finally {
      release();
    }
  }
}
