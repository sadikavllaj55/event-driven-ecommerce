import { END, type AgentNode } from '../deps.ts';
import { t } from '../i18n.ts';

export const guardIn: AgentNode = async (state, deps, ctx) => {
  const result = await deps.inputGuard.check(state.input.message);
  if (result.blocked) {
    const text = t(result.reason === 'too_long' ? 'blocked_too_long' : 'blocked_empty', 'en');
    ctx.emit({ type: 'token', text });
    return { next: END, patch: { answer: text, finishReason: 'blocked', flags: result.flags } };
  }
  if (result.flags.length) ctx.log.warn({ flags: result.flags }, 'input flagged');
  // First-turn, unflagged messages try the semantic cache before any LLM call.
  const cacheable = Boolean(deps.semanticCache && state.input.history.length === 0 && !state.input.summary && result.flags.length === 0);
  return { next: cacheable ? 'cache_lookup' : 'classify', patch: { message: result.sanitized, flags: result.flags, cacheable } };
};
