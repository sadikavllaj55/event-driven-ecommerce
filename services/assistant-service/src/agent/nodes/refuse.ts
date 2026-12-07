import { END, languageOf, type AgentNode } from '../deps.ts';
import { t } from '../i18n.ts';

/** Deterministic refusal: the 8B model does not reliably refuse off-topic or prompt-extraction requests. */
export const refuse: AgentNode = async (state, _deps, ctx) => {
  const text = t(state.refusal ?? 'out_of_scope', languageOf(state));
  ctx.emit({ type: 'token', text });
  return { next: END, patch: { answer: text, finishReason: 'answered' } };
};
