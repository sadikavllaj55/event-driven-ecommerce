import { CircuitBreaker, CircuitOpenError } from '../resilience/circuitBreaker.ts';

interface Host {
  url: string;
  inFlight: number;
  breaker: CircuitBreaker;
}

/** Connection-level failures and server errors count toward a host's circuit; 4xx (e.g. missing model) do not. */
export function isHostFailure(err: unknown): boolean {
  // A client disconnect aborts the request; that says nothing about the host's health.
  if (err instanceof Error && (err.name === 'AbortError' || err.name === 'LlmAbortedError')) return false;
  const status = (err as { status_code?: number }).status_code;
  if (status !== undefined) return status >= 500;
  return true;
}

/**
 * Several Ollama nodes behind a least-loaded router: each request goes to the healthy host with the
 * fewest in-flight requests; hosts with an open circuit are skipped until their cooldown ends.
 */
export class OllamaHostPool {
  readonly #hosts: Host[];
  #rr = 0;

  constructor(urls: string[], breaker: { failureThreshold?: number; cooldownMs?: number } = {}) {
    if (urls.length === 0) throw new Error('at least one Ollama host is required');
    this.#hosts = urls.map((url) => ({
      url,
      inFlight: 0,
      breaker: new CircuitBreaker({ name: `ollama ${url}`, failureThreshold: breaker.failureThreshold ?? 3, cooldownMs: breaker.cooldownMs ?? 15_000, isFailure: isHostFailure }),
    }));
  }

  get size(): number {
    return this.#hosts.length;
  }

  async exec<T>(fn: (url: string) => Promise<T>): Promise<T> {
    const candidates = this.#hosts.filter((h) => h.breaker.available);
    if (candidates.length === 0) {
      throw new CircuitOpenError('ollama (all hosts)', Math.min(...this.#hosts.map(() => 15_000)));
    }
    const min = Math.min(...candidates.map((h) => h.inFlight));
    const least = candidates.filter((h) => h.inFlight === min);
    const host = least[this.#rr++ % least.length];
    host.inFlight++;
    try {
      return await host.breaker.exec(() => fn(host.url));
    } finally {
      host.inFlight--;
    }
  }

  snapshot() {
    return this.#hosts.map((h) => ({ url: h.url, inFlight: h.inFlight, ...h.breaker.snapshot() }));
  }
}
