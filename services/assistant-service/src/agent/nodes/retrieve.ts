import type { AgentNode } from '../deps.ts';
import { languageOf } from '../deps.ts';
import { INTENT_POLICY } from '../policy.ts';
import { redactPII } from '../../guardrails/pii.ts';

export const retrieve: AgentNode = async (state, deps, ctx) => {
  const query = state.standaloneQuery ?? state.message;
  const policy = INTENT_POLICY[state.classification!.intent];
  const retrieved = await deps.retriever.retrieve(query, { language: languageOf(state), k: deps.settings.retrieveK, signal: ctx.signal, audience: policy.audience });
  const chunks = retrieved.map((chunk) => ({ ...chunk, title: redactPII(chunk.title).text, content: redactPII(chunk.content).text }));
  ctx.log.debug({ query, hits: chunks.length }, 'retrieved');
  const hasTools = deps.tools.definitions(policy.tools).length > 0;
  if (chunks.length === 0 && !hasTools) return { next: 'handoff', patch: { chunks, handoffReason: 'no_data' } };
  return { next: 'generate', patch: { chunks } };
};
