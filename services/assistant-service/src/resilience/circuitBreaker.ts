export class CircuitOpenError extends Error {
  readonly retryAfterMs: number;
  constructor(name: string, retryAfterMs: number) {
    super(`circuit ${name} is open`);
    this.retryAfterMs = retryAfterMs;
  }
}

export type CircuitState = 'closed' | 'open' | 'half_open';

export interface CircuitBreakerOptions {
  name: string;
  /** Consecutive failures that open the circuit. */
  failureThreshold?: number;
  /** How long the circuit stays open before a single trial call is allowed. */
  cooldownMs?: number;
  /** Which errors count as failures (e.g. not 4xx client errors). */
  isFailure?: (err: unknown) => boolean;
  now?: () => number;
}

/**
 * Consecutive-failure circuit breaker: closed → open (fail fast) → half-open (one trial) → closed/open.
 * Stops hammering a dead dependency and lets callers fall back immediately.
 */
export class CircuitBreaker {
  readonly name: string;
  readonly #threshold: number;
  readonly #cooldownMs: number;
  readonly #isFailure: (err: unknown) => boolean;
  readonly #now: () => number;
  #failures = 0;
  #openedAt = 0;
  #state: CircuitState = 'closed';
  #trialInFlight = false;

  constructor(o: CircuitBreakerOptions) {
    this.name = o.name;
    this.#threshold = o.failureThreshold ?? 5;
    this.#cooldownMs = o.cooldownMs ?? 30_000;
    this.#isFailure = o.isFailure ?? (() => true);
    this.#now = o.now ?? Date.now;
  }

  get state(): CircuitState {
    if (this.#state === 'open' && this.#now() - this.#openedAt >= this.#cooldownMs) this.#state = 'half_open';
    return this.#state;
  }

  /** True if a call would be attempted right now. */
  get available(): boolean {
    const s = this.state;
    return s === 'closed' || (s === 'half_open' && !this.#trialInFlight);
  }

  async exec<T>(fn: () => Promise<T>): Promise<T> {
    const s = this.state;
    if (s === 'open' || (s === 'half_open' && this.#trialInFlight)) {
      throw new CircuitOpenError(this.name, Math.max(0, this.#cooldownMs - (this.#now() - this.#openedAt)));
    }
    const trial = s === 'half_open';
    if (trial) this.#trialInFlight = true;
    try {
      const result = await fn();
      this.#failures = 0;
      this.#state = 'closed';
      return result;
    } catch (err) {
      if (this.#isFailure(err)) {
        this.#failures++;
        if (trial || this.#failures >= this.#threshold) {
          this.#state = 'open';
          this.#openedAt = this.#now();
        }
      } else if (trial) {
        this.#state = 'closed';
        this.#failures = 0;
      }
      throw err;
    } finally {
      if (trial) this.#trialInFlight = false;
    }
  }

  snapshot() {
    return { name: this.name, state: this.state, consecutiveFailures: this.#failures };
  }
}
