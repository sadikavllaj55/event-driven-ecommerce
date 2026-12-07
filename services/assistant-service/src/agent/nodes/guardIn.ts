import { END, type AgentNode } from '../deps.ts';
import { t } from '../i18n.ts';

export const guardIn: AgentNode = async (state, deps, ctx) => {
  const result = await deps.inputGuard.check(state.input.message, ctx.signal);
  if (result.blocked) {
    if (result.reason === 'unsafe') ctx.log.warn({ flags: result.flags }, 'input blocked by moderation');
    const text = t(result.reason === 'too_long' ? 'blocked_too_long' : result.reason === 'unsafe' ? 'blocked_unsafe' : 'blocked_empty', 'en');
    ctx.emit({ type: 'token', text });
    return {
      next: END,
      patch: {
        answer: text,
        finishReason: 'blocked',
        flags: result.flags,
        piiPlaceholders: { ...state.input.piiPlaceholders, ...result.placeholders },
      },
    };
  }
  if (result.flags.length) ctx.log.warn({ flags: result.flags }, 'input flagged');
  // First-turn, unflagged messages try the semantic cache before any LLM call.
  const cacheable = Boolean(deps.semanticCache && state.input.history.length === 0 && !state.input.summary && result.flags.length === 0);
  return {
    next: cacheable ? 'cache_lookup' : 'classify',
    patch: {
      message: result.sanitized,
      flags: result.flags,
      cacheable,
      piiPlaceholders: { ...state.input.piiPlaceholders, ...result.placeholders },
    },
  };
};
