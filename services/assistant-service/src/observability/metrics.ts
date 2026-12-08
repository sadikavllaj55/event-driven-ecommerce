import { Counter, Gauge, Histogram, Registry } from '@prometheus-io/client';
import type { AgentEvent } from '../agent/types.ts';

export interface AssistantMetricsOptions {
  toolNames: readonly string[];
  ollamaQueueDepth: () => number;
  ollamaUp: () => boolean;
}

export class AssistantMetrics {
  readonly registry = new Registry();
  readonly #ttft: Histogram;
  readonly #tokens: Counter<'type'>;
  readonly #toolCalls: Counter<'tool' | 'status'>;
  readonly #handoffs: Counter;
  readonly #requests: Counter<'outcome'>;
  readonly #responseDuration: Histogram;
  readonly #feedback: Counter<'rating'>;
  readonly #moderationBlocks: Counter<'stage'>;
  readonly #ollamaQueueDepth: Gauge;
  readonly #ollamaUp: Gauge;
  readonly #toolNames: Set<string>;
  readonly #getOllamaQueueDepth: () => number;
  readonly #isOllamaUp: () => boolean;

  constructor(options: AssistantMetricsOptions) {
    this.#toolNames = new Set(options.toolNames);
    this.#getOllamaQueueDepth = options.ollamaQueueDepth;
    this.#isOllamaUp = options.ollamaUp;
    this.#ttft = new Histogram({
      name: 'assistant_ttft_seconds',
      help: 'Time from the start of an assistant run until its first streamed token.',
      buckets: [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 5, 10, 30, 60],
      registers: [this.registry],
    });
    this.#tokens = new Counter<'type'>({
      name: 'assistant_tokens_total',
      help: 'Tokens used by assistant runs, split by prompt and completion.',
      labelNames: ['type'] as const,
      registers: [this.registry],
    });
    this.#toolCalls = new Counter<'tool' | 'status'>({
      name: 'assistant_tool_calls_total',
      help: 'Completed assistant tool calls by tool and outcome.',
      labelNames: ['tool', 'status'] as const,
      registers: [this.registry],
    });
    this.#handoffs = new Counter({
      name: 'assistant_handoffs_total',
      help: 'Assistant runs that ended in a human handoff.',
      registers: [this.registry],
    });
    this.#requests = new Counter<'outcome'>({
      name: 'assistant_requests_total',
      help: 'Completed assistant runs by finish reason.',
      labelNames: ['outcome'] as const,
      registers: [this.registry],
    });
    this.#responseDuration = new Histogram({
      name: 'assistant_response_seconds',
      help: 'Time from the start of an assistant run until its done event.',
      buckets: [0.5, 1, 2, 4, 8, 10, 15, 30, 60, 120],
      registers: [this.registry],
    });
    this.#feedback = new Counter<'rating'>({
      name: 'assistant_feedback_total',
      help: 'Accepted feedback submissions by rating.',
      labelNames: ['rating'] as const,
      registers: [this.registry],
    });
    this.#moderationBlocks = new Counter<'stage'>({
      name: 'assistant_moderation_blocks_total',
      help: 'Content rejected by moderation, split by input or output stage.',
      labelNames: ['stage'] as const,
      registers: [this.registry],
    });
    this.#ollamaQueueDepth = new Gauge({
      name: 'ollama_queue_depth',
      help: 'Number of LLM requests waiting for an Ollama concurrency slot.',
      registers: [this.registry],
    });
    this.#ollamaUp = new Gauge({
      name: 'assistant_ollama_up',
      help: 'Whether the Ollama readiness probe is succeeding.',
      registers: [this.registry],
    });
  }

  record(event: AgentEvent): void {
    if (event.type === 'tool_call' && event.status !== 'started') {
      const tool = this.#toolNames.has(event.name) ? event.name : 'other';
      this.#toolCalls.inc({ tool, status: event.status });
    }

    if (event.type !== 'done') return;

    if (event.ttftMs !== null && Number.isFinite(event.ttftMs) && event.ttftMs >= 0) {
      this.#ttft.observe(event.ttftMs / 1_000);
    }
    if (event.usage.promptTokens > 0) this.#tokens.inc({ type: 'prompt' }, event.usage.promptTokens);
    if (event.usage.completionTokens > 0) this.#tokens.inc({ type: 'completion' }, event.usage.completionTokens);
    if (event.finishReason === 'handoff') this.#handoffs.inc();
    this.#requests.inc({ outcome: event.finishReason });
    if (Number.isFinite(event.latencyMs) && event.latencyMs >= 0) this.#responseDuration.observe(event.latencyMs / 1_000);
  }

  recordFeedback(rating: 'up' | 'down'): void {
    this.#feedback.inc({ rating });
  }

  recordModerationBlock(stage: 'input' | 'output'): void {
    this.#moderationBlocks.inc({ stage });
  }

  async metrics(): Promise<string> {
    this.#ollamaQueueDepth.set(this.#getOllamaQueueDepth());
    this.#ollamaUp.set(this.#isOllamaUp() ? 1 : 0);
    return this.registry.metrics();
  }
}
