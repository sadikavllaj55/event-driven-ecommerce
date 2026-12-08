import { withLangfuseAttributes, withSpan } from '../observability/tracing.ts';
import { LlmAbortedError } from '../llm/router.ts';
import { END, languageOf, type AgentDeps, type AgentNode, type NodeName, type Transition } from './deps.ts';
import { PROMPT_VERSION } from './prompts.ts';
import { INTENT_POLICY } from './policy.ts';
import { t } from './i18n.ts';
import type { AgentEvent, AgentInput, AgentState, RunContext } from './types.ts';
import { guardIn } from './nodes/guardIn.ts';
import { classify } from './nodes/classify.ts';
import { rewrite } from './nodes/rewrite.ts';
import { clarify } from './nodes/clarify.ts';
import { retrieve } from './nodes/retrieve.ts';
import { generate } from './nodes/generate.ts';
import { verify } from './nodes/verify.ts';
import { handoff } from './nodes/handoff.ts';
import { refuse } from './nodes/refuse.ts';
import { cacheLookup } from './nodes/cacheLookup.ts';
import { OverloadedError } from '../resilience/semaphore.ts';
import { CircuitOpenError } from '../resilience/circuitBreaker.ts';
import type { Logger } from '../observability/logger.ts';

const NODES: Record<NodeName, AgentNode> = {
  guard_in: guardIn,
  classify,
  rewrite,
  clarify,
  retrieve,
  generate,
  verify,
  handoff,
  refuse,
  cache_lookup: cacheLookup,
};

// Nodes that never call the LLM; admission is only needed once the run leaves them.
const NO_LLM_NODES = new Set<string>(['guard_in', 'cache_lookup']);

// Longest legal path is ~9 nodes (incl. one regeneration); anything beyond is a routing bug.
const MAX_STEPS = 16;

export function initialState(input: AgentInput): AgentState {
  return {
    input,
    message: input.message,
    piiPlaceholders: input.piiPlaceholders ?? {},
    flags: [],
    classification: null,
    standaloneQuery: null,
    chunks: [],
    tools: [],
    agentMessages: null,
    answer: '',
    attempts: 0,
    grounding: null,
    handoffReason: null,
    afterCache: null,
    cacheable: false,
    cached: false,
    refusal: null,
    finishReason: null,
    models: new Set(),
    usage: { promptTokens: 0, completionTokens: 0 },
    promptVersion: PROMPT_VERSION,
    promptInstructions: '',
  };
}

/** Runs the agent graph (ADR 0003) for one user message, emitting SSE events (ADR 0004). */
export class Assistant {
  readonly deps: AgentDeps;
  constructor(deps: AgentDeps) {
    this.deps = deps;
  }

  async run(input: AgentInput, emit: (e: AgentEvent) => void, signal: AbortSignal, log: Logger): Promise<AgentState> {
    const started = performance.now();
    const state = initialState(input);
    const steps: { node: string; ms: number }[] = [];
    let firstTokenAt: number | null = null;
    const citations: Extract<AgentEvent, { type: 'citation' }>[] = [];
    const ctx: RunContext = {
      emit: (e) => {
        if (signal.aborted) return;
        if (e.type === 'token' && firstTokenAt === null) firstTokenAt = performance.now();
        if (e.type === 'citation') citations.push(e);
        if (e.type === 'revise') firstTokenAt = null;
        emit(e);
      },
      signal,
      log: log.child({ conversationId: input.conversationId }),
    };

    let node: NodeName | typeof END = 'guard_in';
    let release: (() => void) | undefined;
    try {
      const selectedPrompt = await this.deps.promptVariants?.select(input.userId);
      if (selectedPrompt) {
        state.promptVersion = selectedPrompt.promptVersion;
        state.promptInstructions = selectedPrompt.instructions;
      }
      ctx.emit({ type: 'meta', conversationId: input.conversationId, messageId: input.messageId, promptVersion: state.promptVersion, schemaVersion: 1 });

      while (node !== END) {
        if (!release && this.deps.admission && !NO_LLM_NODES.has(node)) {
          const a = this.deps.admission;
          if (a.active >= a.o.limit) ctx.emit({ type: 'status', message: `Lots of people are chatting right now; you're #${a.waiting + 1} in line.` });
          release = await a.acquire(signal);
        }
        if (steps.length >= MAX_STEPS) throw new Error(`agent exceeded ${MAX_STEPS} steps`);
        if (signal.aborted) throw new LlmAbortedError('request aborted');
        const current: NodeName = node;
        const start = performance.now();
        const transition: Transition = await withLangfuseAttributes(
          { 'langfuse.trace.metadata.promptVersion': state.promptVersion },
          () =>
            withSpan(
              `agent.${current}`,
              { 'agent.node': current, 'langfuse.observation.type': 'agent' },
              () => NODES[current](state, this.deps, ctx),
            ),
        );
        steps.push({ node: current, ms: Math.round(performance.now() - start) });
        Object.assign(state, transition.patch);
        node = transition.next;
      }
      if (state.finishReason === 'answered') this.#emitCitations(state, ctx);
    } catch (err) {
      if (err instanceof LlmAbortedError || signal.aborted) {
        state.finishReason = 'aborted';
        ctx.log.info({ node }, 'aborted by client');
      } else {
        state.finishReason = 'error';
        const code = err instanceof OverloadedError ? 'overloaded' : err instanceof CircuitOpenError ? 'unavailable' : 'agent_error';
        ctx.log.error({ err, node, code }, 'agent failed');
        ctx.emit({ type: 'error', code, message: t('error', languageOf(state)), retryable: true });
      }
    }

    release?.();
    ctx.emit({
      type: 'done',
      finishReason: state.finishReason ?? 'error',
      intent: state.classification?.intent ?? null,
      models: [...state.models],
      usage: state.usage,
      steps,
      latencyMs: Math.round(performance.now() - started),
      ttftMs: firstTokenAt === null ? null : Math.round(firstTokenAt - started),
      cached: state.cached,
    });
    // Only verified (or verification-free) answers to cacheable first-turn questions are cached.
    // A cached answer is served many times, so only answers verified on the first attempt are admitted.
    const cacheableIntent = state.classification ? INTENT_POLICY[state.classification.intent].cacheable : false;
    if (state.cacheable && cacheableIntent && !state.cached && state.finishReason === 'answered' && state.grounding?.grounded && state.attempts === 0 && this.deps.semanticCache) {
      const scope = { language: languageOf(state), intent: state.classification!.intent };
      void this.deps.semanticCache
        .store(state.message, scope, state.answer, citations.map(({ type: _t, ...c }) => c), state.promptVersion)
        .catch((err: Error) => ctx.log.warn({ errType: err.name }, 'semantic cache store failed'));
    }
    ctx.log.info(
      { intent: state.classification?.intent, finishReason: state.finishReason, steps: steps.map((s) => s.node).join('>'), tools: state.tools.length, latencyMs: Math.round(performance.now() - started) },
      'agent run',
    );
    return state;
  }

  /** Emit citation events only for sources the answer actually references ([n]). */
  #emitCitations(state: AgentState, ctx: RunContext): void {
    const cited = new Set([...state.answer.matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1])));
    for (const index of [...cited].sort((a, b) => a - b)) {
      const chunk = state.chunks[index - 1];
      if (chunk) ctx.emit({ type: 'citation', index, title: chunk.title, url: chunk.url, snippet: chunk.content.slice(0, 200) });
    }
  }
}
