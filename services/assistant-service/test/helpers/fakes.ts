import type { LlmGateway, LlmRequest, LlmResult, ToolCall } from '../../src/llm/router.ts';
import { Assistant } from '../../src/agent/assistant.ts';
import { DEFAULT_SETTINGS, type AgentDeps } from '../../src/agent/deps.ts';
import { ToolRegistry, type AgentTool } from '../../src/agent/tools/registry.ts';
import { InMemoryPendingActionStore } from '../../src/agent/tools/pendingActions.ts';
import { HeuristicInputGuard } from '../../src/guardrails/inputGuard.ts';
import { RegexOutputFilter } from '../../src/guardrails/outputFilter.ts';
import type { HandoffRequest, HandoffService } from '../../src/agent/handoff.ts';
import type { AgentEvent, AgentInput, KnowledgeChunk } from '../../src/agent/types.ts';
import type { Retriever } from '../../src/rag/retriever.ts';
import { createLogger } from '../../src/observability/logger.ts';

export const logger = createLogger({ LOG_LEVEL: 'info', NODE_ENV: 'test', OTEL_SERVICE_NAME: 'test' });

export type Reply = string | { content?: string; toolCalls?: ToolCall[] } | Error;
export type Script = (req: LlmRequest, nth: number) => Reply;

/** Scripted LLM: `script(req, nth)` decides the reply per task; content is streamed in small deltas. */
export class FakeLlm implements LlmGateway {
  readonly calls: LlmRequest[] = [];
  readonly #script: Script;
  readonly #counts = new Map<string, number>();
  constructor(script: Script) {
    this.#script = script;
  }

  tasks(): string[] {
    return this.calls.map((c) => c.task);
  }

  async chat(req: LlmRequest): Promise<LlmResult> {
    this.calls.push(req);
    const nth = this.#counts.get(req.task) ?? 0;
    this.#counts.set(req.task, nth + 1);
    const reply = this.#script(req, nth);
    if (reply instanceof Error) throw reply;
    const { content = '', toolCalls = [] } = typeof reply === 'string' ? { content: reply } : reply;
    for (let i = 0; i < content.length; i += 7) req.onToken?.(content.slice(i, i + 7));
    return {
      content,
      toolCalls,
      model: req.role === 'agent' ? 'fake-agent' : req.role === 'safety' ? 'fake-safety' : 'fake-router',
      usage: { promptTokens: 10, completionTokens: 5 },
      fallbackUsed: false,
      durationMs: 1,
    };
  }
}

export function classification(intent: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    intent,
    confidence: 0.9,
    language: 'en',
    wantsHuman: false,
    slots: { orderId: null, productId: null, productQuery: null },
    ...extra,
  });
}

export const grounded = JSON.stringify({ grounded: true, unsupportedClaims: [] });
export const ungrounded = JSON.stringify({ grounded: false, unsupportedClaims: ['Returns are free for 30 days'] });

export class FakeHandoff implements HandoffService {
  readonly requests: HandoffRequest[] = [];
  async requestHandoff(req: HandoffRequest) {
    this.requests.push(req);
    return { ticketId: 'ticket-1' };
  }
}

export class FakeRetriever implements Retriever {
  readonly queries: string[] = [];
  readonly #chunks: KnowledgeChunk[];
  constructor(chunks: KnowledgeChunk[] = []) {
    this.#chunks = chunks;
  }
  async retrieve(query: string) {
    this.queries.push(query);
    return this.#chunks;
  }
}

export function setup(script: Script, overrides: Partial<AgentDeps> & { toolList?: AgentTool[] } = {}) {
  const llm = new FakeLlm(script);
  const handoff = new FakeHandoff();
  const retriever = overrides.retriever ?? new FakeRetriever();
  const pending = new InMemoryPendingActionStore();
  const deps: AgentDeps = {
    llm,
    tools: new ToolRegistry(overrides.toolList ?? [], 200, pending),
    retriever,
    inputGuard: new HeuristicInputGuard(2_000),
    outputFilter: new RegexOutputFilter(),
    handoff,
    settings: { ...DEFAULT_SETTINGS, holdBackChars: 40 },
    now: () => new Date('2026-12-06T12:00:00Z'),
    ...overrides,
  };
  return { llm, handoff, pending, retriever: retriever as FakeRetriever, assistant: new Assistant(deps), deps };
}

export async function run(assistant: Assistant, message: string, opts: Partial<AgentInput> & { signal?: AbortSignal } = {}) {
  const events: AgentEvent[] = [];
  const state = await assistant.run(
    { conversationId: 'c1', messageId: 'm1', userId: 'user-42', message, history: [], ...opts },
    (e) => events.push(e),
    opts.signal ?? new AbortController().signal,
    logger,
  );
  const text = events.filter((e) => e.type === 'token').map((e) => (e as { text: string }).text).join('');
  const types = events.map((e) => e.type);
  const done = events.find((e) => e.type === 'done') as Extract<AgentEvent, { type: 'done' }>;
  return { state, events, text, types, done };
}
