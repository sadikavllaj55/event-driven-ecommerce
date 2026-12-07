import { END, type AgentNode } from '../deps.ts';

const CHUNK = 24;

/** Runs before classification: a hit is answered with zero LLM calls (streamed in chunks, with citations). */
export const cacheLookup: AgentNode = async (state, deps, ctx) => {
  try {
    const hit = await deps.semanticCache!.lookup(state.message, ctx.signal);
    if (!hit) return { next: 'classify' };
    ctx.log.info({ similarity: Number(hit.similarity.toFixed(3)), cachedQuestion: hit.question }, 'semantic cache hit');
    for (let i = 0; i < hit.answer.length; i += CHUNK) ctx.emit({ type: 'token', text: hit.answer.slice(i, i + CHUNK) });
    for (const c of hit.citations) ctx.emit({ type: 'citation', ...c });
    return {
      next: END,
      patch: {
        answer: hit.answer,
        finishReason: 'answered',
        cached: true,
        classification: { intent: hit.intent as never, confidence: 1, language: hit.language, wantsHuman: false, slots: { orderId: null, productId: null, productQuery: null } },
      },
    };
  } catch (err) {
    if (ctx.signal.aborted) throw err;
    ctx.log.warn({ err: (err as Error).message }, 'semantic cache lookup failed');
    return { next: 'classify' };
  }
};
