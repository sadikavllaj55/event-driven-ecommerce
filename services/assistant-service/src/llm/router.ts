import { Ollama, type Message, type Options, type Tool, type ToolCall } from 'ollama';
import type { Logger } from '../observability/logger.ts';
import { withSpan } from '../observability/tracing.ts';
import { OllamaHostPool } from './hostPool.ts';
import { Semaphore, OverloadedError } from '../resilience/semaphore.ts';
import { CircuitOpenError } from '../resilience/circuitBreaker.ts';

export type { Message, Tool, ToolCall };

/** agent = generation with tools; router = small/fast model for classify, rewrite, clarify, verify. */
export type ModelRole = 'agent' | 'router' | 'safety' | 'vision';

export interface LlmRequest {
  role: ModelRole;
  /** Short label for traces/logs, e.g. "classify". */
  task: string;
  messages: Message[];
  tools?: Tool[];
  /** JSON schema for structured outputs. */
  format?: Record<string, unknown>;
  options?: Partial<Options>;
  signal?: AbortSignal;
  /** Called with each streamed content delta. Fallback is impossible once a token was delivered. */
  onToken?: (delta: string) => void;
}

export interface LlmUsage {
  promptTokens: number;
  completionTokens: number;
}

export interface LlmResult {
  content: string;
  toolCalls: ToolCall[];
  model: string;
  usage: LlmUsage;
  fallbackUsed: boolean;
  durationMs: number;
}

/** The agent depends on this interface only, so tests can inject a scripted fake. */
export interface LlmGateway {
  chat(req: LlmRequest): Promise<LlmResult>;
}

export class LlmError extends Error {
  readonly retryable: boolean;
  readonly model: string;
  constructor(message: string, model: string, retryable: boolean, options?: ErrorOptions) {
    super(message, options);
    this.model = model;
    this.retryable = retryable;
  }
}

export class LlmAbortedError extends Error {
  name = 'LlmAbortedError';
}

export interface RoleConfig {
  /** Ordered chain: first is primary, the rest are fallbacks. */
  models: string[];
  firstTokenTimeoutMs: number;
  totalTimeoutMs: number;
  /** Concurrent requests for this role across all hosts (≈ OLLAMA_NUM_PARALLEL × hosts). */
  concurrency?: number;
  /** Waiting requests beyond this are rejected with OverloadedError. */
  maxQueue?: number;
  maxWaitMs?: number;
}

export interface ModelRouterOptions {
  /** One URL, or a pool of Ollama nodes (least-loaded routing with per-host circuit breakers). */
  host: string | OllamaHostPool;
  roles: Record<ModelRole, RoleConfig>;
  logger: Logger;
  /** Injected for tests; defaults to global fetch. */
  fetch?: typeof fetch;
}

const RETRYABLE_STATUS = new Set([404, 408, 429, 500, 502, 503, 504]);

/**
 * Routes requests to a model chain per role with first-token and total timeouts,
 * per-request cancellation, and fallback to the next model on timeout/overload/missing model.
 */
export class ModelRouter implements LlmGateway {
  readonly #opts: ModelRouterOptions;
  readonly #capabilities = new Map<string, Promise<Set<string>>>();
  readonly #pool: OllamaHostPool;
  readonly #limits: Record<ModelRole, Semaphore>;

  constructor(opts: ModelRouterOptions) {
    this.#opts = opts;
    this.#pool = typeof opts.host === 'string' ? new OllamaHostPool([opts.host]) : opts.host;
    const limit = (role: ModelRole, fallback: number) =>
      new Semaphore({
        name: `llm ${role}`,
        limit: opts.roles[role].concurrency ?? fallback * this.#pool.size,
        maxQueue: opts.roles[role].maxQueue ?? 32,
        maxWaitMs: opts.roles[role].maxWaitMs ?? 60_000,
      });
    this.#limits = {
      agent: limit('agent', 2),
      router: limit('router', 4),
      safety: limit('safety', 2),
      vision: limit('vision', 1),
    };
  }

  get hosts() {
    return this.#pool.snapshot();
  }

  get queues() {
    return Object.fromEntries(Object.entries(this.#limits).map(([role, s]) => [role, { active: s.active, waiting: s.waiting, limit: s.o.limit }]));
  }

  async chat(req: LlmRequest): Promise<LlmResult> {
    // Queue time is excluded from the model timeouts: timers start once a slot is granted.
    const release = await this.#limits[req.role].acquire(req.signal).catch((err) => {
      if (req.signal?.aborted) throw new LlmAbortedError('request aborted', { cause: err });
      throw err;
    });
    try {
      return await this.#chat(req);
    } finally {
      release();
    }
  }

  async #chat(req: LlmRequest): Promise<LlmResult> {
    const chain = this.#opts.roles[req.role].models;
    let lastError: unknown;
    for (let i = 0; i < chain.length; i++) {
      const model = chain[i];
      let delivered = false;
      try {
        const onToken = req.onToken
          ? (d: string) => {
              delivered = true;
              req.onToken!(d);
            }
          : undefined;
        const result = await withSpan(
          `llm.${req.task}`,
          { 'llm.model': model, 'llm.role': req.role, 'langfuse.observation.type': 'generation' },
          async (span) => {
            const result = await this.#pool.exec((host) => this.#attempt(host, model, { ...req, onToken }));
            span.setAttributes({
              'gen_ai.system': 'ollama',
              'gen_ai.operation.name': 'chat',
              'gen_ai.request.model': model,
              'gen_ai.response.model': result.model,
              'gen_ai.usage.input_tokens': result.usage.promptTokens,
              'gen_ai.usage.output_tokens': result.usage.completionTokens,
              'gen_ai.usage.total_tokens': result.usage.promptTokens + result.usage.completionTokens,
            });
            return result;
          },
        );
        return { ...result, fallbackUsed: i > 0 };
      } catch (err) {
        lastError = err;
        if (err instanceof LlmAbortedError || req.signal?.aborted) throw new LlmAbortedError('request aborted', { cause: err });
        const retryable = (err instanceof LlmError && err.retryable) || err instanceof CircuitOpenError;
        if (!retryable || delivered || i === chain.length - 1) break;
        this.#opts.logger.warn({ model, task: req.task, errType: (err as Error).name, next: chain[i + 1] }, 'llm fallback');
      }
    }
    throw lastError;
  }

  async #attempt(host: string, model: string, req: LlmRequest): Promise<Omit<LlmResult, 'fallbackUsed'>> {
    const role = this.#opts.roles[req.role];
    const controller = new AbortController();
    const signal = req.signal ? AbortSignal.any([req.signal, controller.signal]) : controller.signal;
    let timedOut: string | undefined;
    const timeout = (kind: string, ms: number) =>
      setTimeout(() => {
        timedOut = `${kind} timeout after ${ms}ms`;
        controller.abort();
      }, ms);
    let firstTokenTimer: NodeJS.Timeout | undefined = timeout('first-token', role.firstTokenTimeoutMs);
    const totalTimer = timeout('total', role.totalTimeoutMs);
    const baseFetch = this.#opts.fetch ?? fetch;
    const client = new Ollama({
      host,
      fetch: (input, init) =>
        baseFetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal }),
    });

    const start = performance.now();
    try {
      const think = (await this.#capabilitiesOf(client, host, model)).has('thinking') ? { think: false as const } : {};
      const stream = await client.chat({
        model,
        messages: req.messages,
        tools: req.tools,
        format: req.format,
        options: req.options,
        stream: true,
        ...think,
      });
      let content = '';
      const toolCalls: ToolCall[] = [];
      let usage: LlmUsage = { promptTokens: 0, completionTokens: 0 };
      for await (const chunk of stream) {
        const delta = chunk.message?.content ?? '';
        if (firstTokenTimer && (delta || chunk.message?.tool_calls?.length)) {
          clearTimeout(firstTokenTimer);
          firstTokenTimer = undefined;
        }
        if (delta) {
          content += delta;
          req.onToken?.(delta);
        }
        if (chunk.message?.tool_calls) toolCalls.push(...chunk.message.tool_calls);
        if (chunk.done) usage = { promptTokens: chunk.prompt_eval_count ?? 0, completionTokens: chunk.eval_count ?? 0 };
      }
      return { content, toolCalls, model, usage, durationMs: Math.round(performance.now() - start) };
    } catch (err) {
      if (req.signal?.aborted) throw new LlmAbortedError('request aborted', { cause: err });
      if (timedOut) throw Object.assign(new LlmError(`${model}: ${timedOut}`, model, true, { cause: err }), { status_code: 504 });
      const status = (err as { status_code?: number }).status_code;
      const network = (err as { cause?: { code?: string } }).cause?.code;
      const retryable = (status !== undefined && RETRYABLE_STATUS.has(status)) || network === 'ECONNRESET' || network === 'UND_ERR_SOCKET';
      // status_code is kept so the host pool can tell server/connection failures from client errors.
      throw Object.assign(new LlmError(`${model}: ${(err as Error).message}`, model, retryable, { cause: err }), { status_code: status });
    } finally {
      clearTimeout(firstTokenTimer);
      clearTimeout(totalTimer);
    }
  }

  /** Cached per model; `think` must only be sent to models with the thinking capability. */
  #capabilitiesOf(client: Ollama, host: string, model: string): Promise<Set<string>> {
    const key = `${host}|${model}`;
    let caps = this.#capabilities.get(key);
    if (!caps) {
      caps = client
        .show({ model })
        .then((r) => new Set(r.capabilities ?? []))
        .catch((err) => {
          this.#capabilities.delete(key);
          throw err;
        });
      this.#capabilities.set(key, caps);
    }
    return caps;
  }
}

export { OverloadedError };
