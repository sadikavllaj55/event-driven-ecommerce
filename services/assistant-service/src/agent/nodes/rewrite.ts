import { z } from 'zod';
import { INTENT_POLICY } from '../policy.ts';
import { rewritePrompt, transcript } from '../prompts.ts';
import { structuredChat } from '../structured.ts';
import { LlmAbortedError } from '../../llm/router.ts';
import { track, type AgentNode } from '../deps.ts';
import { escapeUntrustedData } from '../../guardrails/untrusted.ts';

const schema = z.object({ query: z.string().min(1).max(500) });

export const rewrite: AgentNode = async (state, deps, ctx) => {
  const next = INTENT_POLICY[state.classification!.intent].retrieve ? 'retrieve' : 'generate';
  try {
    const history = transcript(state.input.history, 6, state.input.summary);
    const { data, result } = await structuredChat(deps.llm, schema, {
      role: 'router',
      task: 'rewrite',
      signal: ctx.signal,
      messages: [
        { role: 'system', content: rewritePrompt() },
        { role: 'user', content: `${history ? `Conversation:\n${escapeUntrustedData(history)}\n\n` : ''}Latest user message:\n${escapeUntrustedData(state.message)}` },
      ],
    });
    track(state, result);
    return { next, patch: { standaloneQuery: data.query.trim() } };
  } catch (err) {
    if (err instanceof LlmAbortedError) throw err;
    // Degrade gracefully: the original message still works for retrieval and tools.
    ctx.log.warn({ errType: (err as Error).name }, 'rewrite failed, using original message');
    return { next, patch: { standaloneQuery: state.message } };
  }
};
