import type { LlmGateway, LlmResult } from '../llm/router.ts';
import type { InputGuard } from '../guardrails/inputGuard.ts';
import type { OutputFilter } from '../guardrails/outputFilter.ts';
import type { Retriever } from '../rag/retriever.ts';
import type { ToolRegistry } from './tools/registry.ts';
import type { HandoffService } from './handoff.ts';
import type { SemanticCache } from '../cache/semanticCache.ts';
import type { Semaphore } from '../resilience/semaphore.ts';
import type { AgentState, RunContext } from './types.ts';

export interface AgentSettings {
  maxToolIterations: number;
  maxParallelTools: number;
  maxToolCallsPerTurn: number;
  historyTurns: number;
  minIntentConfidence: number;
  retrieveK: number;
  /** Characters buffered before streaming while tools are available (preamble suppression). */
  holdBackChars: number;
  verifyGrounding: boolean;
  /** Model that judges sentences the lexical check couldn't confirm (the 1.7B router missed invented claims). */
  verifyRole: 'agent' | 'router';
}

export const DEFAULT_SETTINGS: AgentSettings = {
  maxToolIterations: 5,
  maxParallelTools: 3,
  maxToolCallsPerTurn: 10,
  historyTurns: 10,
  minIntentConfidence: 0.55,
  retrieveK: 5,
  holdBackChars: 160,
  verifyGrounding: true,
  verifyRole: 'agent',
};

export interface AgentDeps {
  llm: LlmGateway;
  tools: ToolRegistry;
  retriever: Retriever;
  inputGuard: InputGuard;
  outputFilter: OutputFilter;
  handoff: HandoffService;
  settings: AgentSettings;
  now?: () => Date;
  semanticCache?: Pick<SemanticCache, 'lookup' | 'store'>;
  promptVariants?: {
    select(userId: string): Promise<{ promptVersion: string; instructions: string }>;
  };
  /** Admission control, acquired lazily before the first LLM step (cache hits never queue). */
  admission?: Pick<Semaphore, 'acquire' | 'active' | 'waiting' | 'o'>;
}

export const END = 'end';
export type NodeName = 'guard_in' | 'classify' | 'rewrite' | 'clarify' | 'retrieve' | 'generate' | 'verify' | 'handoff' | 'refuse' | 'cache_lookup';

export interface Transition {
  next: NodeName | typeof END;
  patch?: Partial<AgentState>;
}

export type AgentNode = (state: Readonly<AgentState>, deps: AgentDeps, ctx: RunContext) => Promise<Transition>;

/** Usage/model accumulators are the only state nodes update in place. */
export function track(state: Readonly<AgentState>, result: LlmResult): void {
  state.models.add(result.model);
  state.usage.promptTokens += result.usage.promptTokens;
  state.usage.completionTokens += result.usage.completionTokens;
}

export function languageOf(state: Readonly<AgentState>): string {
  return state.classification?.language ?? 'en';
}
