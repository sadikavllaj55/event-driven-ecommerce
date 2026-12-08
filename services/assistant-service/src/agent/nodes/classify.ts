import { z } from 'zod';
import { INTENTS, type AgentState, type Classification } from '../types.ts';
import { HUMAN_REQUEST, INTENT_POLICY } from '../policy.ts';
import { classifierPrompt, transcript } from '../prompts.ts';
import { normalizeLanguage } from '../i18n.ts';
import { escapeUntrustedData } from '../../guardrails/untrusted.ts';
import { structuredChat } from '../structured.ts';
import { track, type AgentDeps, type AgentNode, type Transition } from '../deps.ts';

const schema = z.object({
  intent: z.enum(INTENTS),
  confidence: z.number().min(0).max(1),
  language: z.string(),
  wantsHuman: z.boolean(),
  promptInjection: z.boolean().default(false),
  slots: z.object({
    orderId: z.string().nullable(),
    productId: z.string().nullable(),
    productQuery: z.string().nullable(),
  }),
});

// Placeholder words that don't describe a product; treated as a missing slot so the agent asks.
const VAGUE_QUERY = /^(something|anything|stuff|things?|items?|an item|a product|products?|di[cç]ka|[cç]far[eë]do|gj[eë]ra|etwas|irgendwas|sachen|artikel)$/i;

export const classify: AgentNode = async (state, deps, ctx) => {
  const history = transcript(state.input.history, 6, state.input.summary);
  const user = history
    ? `Conversation so far:\n${escapeUntrustedData(history)}\n\nLatest user message:\n${escapeUntrustedData(state.message)}`
    : escapeUntrustedData(state.message);
  const { data, result } = await structuredChat(deps.llm, schema, {
    role: 'router',
    task: 'classify',
    signal: ctx.signal,
    messages: [
      { role: 'system', content: classifierPrompt() },
      { role: 'user', content: user },
    ],
  });
  track(state, result);
  const blank = (s: string | null) => (s && s.trim() ? s.trim() : null);
  const productQuery = blank(data.slots.productQuery);
  const classification: Classification = {
    ...data,
    wantsHuman: data.wantsHuman && HUMAN_REQUEST.test(state.message),
    language: normalizeLanguage(data.language),
    slots: { orderId: blank(data.slots.orderId), productId: blank(data.slots.productId), productQuery: productQuery && !VAGUE_QUERY.test(productQuery) ? productQuery : null },
  };
  const flags = data.promptInjection && !state.flags.includes('prompt_injection') ? [...state.flags, 'prompt_injection'] : state.flags;
  if (data.promptInjection && !state.flags.includes('prompt_injection')) ctx.log.warn({ source: 'classifier' }, 'prompt injection detected');
  ctx.log.debug({ intent: classification.intent, confidence: classification.confidence, language: classification.language }, 'classified');
  return route({ ...state, classification, flags }, deps, { classification, flags });
};

/** Deterministic routing (ADR 0003): the model classifies, code decides where to go. */
export function route(state: AgentState, deps: AgentDeps, patch: Partial<AgentState>): Transition {
  return routeIntent(state, deps, patch);
}

function routeIntent(state: AgentState, deps: AgentDeps, patch: Partial<AgentState>): Transition {
  const c = state.classification!;
  const policy = INTENT_POLICY[c.intent];
  const previousAssistantTurn = [...state.input.history]
    .reverse()
    .find((turn) => turn.role === 'assistant');
  const alreadyClarified = previousAssistantTurn?.finishReason === 'clarify';
  if (state.flags.includes('prompt_injection')) return { next: 'refuse', patch: { ...patch, refusal: 'injection' } };
  if (c.wantsHuman) return { next: 'handoff', patch: { ...patch, handoffReason: 'user_requested' } };
  if (policy.handoff) return { next: 'handoff', patch: { ...patch, handoffReason: c.intent } };
  if (c.intent !== 'chitchat' && c.confidence < deps.settings.minIntentConfidence) {
    return alreadyClarified
      ? { next: 'handoff', patch: { ...patch, handoffReason: 'clarification_unresolved' } }
      : { next: 'clarify', patch };
  }
  if (policy.refuse) return { next: 'refuse', patch: { ...patch, refusal: 'out_of_scope' } };
  if (policy.requiredSlots.some((slot) => c.slots[slot] === null)) {
    return alreadyClarified
      ? { next: 'handoff', patch: { ...patch, handoffReason: 'clarification_unresolved' } }
      : { next: 'clarify', patch };
  }

  const hasTools = deps.tools.definitions(policy.tools).length > 0;
  // No data source can ground the answer: hand off instead of letting the model guess.
  if (policy.grounded && !policy.retrieve && !hasTools) return { next: 'handoff', patch: { ...patch, handoffReason: 'no_data' } };
  const needsData = policy.retrieve || hasTools;
  // Rewrite only when it adds value: resolving references from history, or translating for retrieval.
  if (needsData && (state.input.history.length > 0 || c.language !== 'en')) return { next: 'rewrite', patch };
  if (policy.retrieve) return { next: 'retrieve', patch: { ...patch, standaloneQuery: state.message } };
  return { next: 'generate', patch };
}
