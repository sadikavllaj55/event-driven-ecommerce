import { z } from 'zod';
import { verifyPrompt } from '../prompts.ts';
import { lexicalGrounding } from '../../guardrails/grounding.ts';
import { structuredChat } from '../structured.ts';
import { LlmAbortedError } from '../../llm/router.ts';
import { END, track, type AgentNode, type Transition } from '../deps.ts';
import type { AgentState, Grounding, RunContext } from '../types.ts';
import { escapeUntrustedData } from '../../guardrails/untrusted.ts';
import { redactPII } from '../../guardrails/pii.ts';

const schema = z.object({
  grounded: z.boolean(),
  unsupportedClaims: z.array(z.string()).max(10),
});

/** Self-check (ADR 0003): judge the answer against retrieved chunks and tool results; one regeneration, then handoff. */
export const verify: AgentNode = async (state, deps, ctx) => {
  // The user's own statements and saved preferences are legitimate sources ("noted: you wear size M").
  const memory = Object.entries(state.input.memory ?? {}).map(([k, v]) => `USER PREFERENCE ${escapeUntrustedData(k)}: ${escapeUntrustedData(v)}`);
  const sources = [
    `USER SAID: ${escapeUntrustedData(state.message)}`,
    ...memory,
    ...state.chunks.map((c, i) => `[${i + 1}] ${escapeUntrustedData(c.title)}: ${escapeUntrustedData(c.content)}`),
    ...state.tools.map((tr) => `TOOL ${tr.name}(${escapeUntrustedData(redactPII(JSON.stringify(tr.args)).text)}) -> ${escapeUntrustedData(tr.content)}`),
  ].join('\n');

  // English answers are checked lexically first; only sentences without lexical support reach the LLM judge.
  const english = (state.classification?.language ?? 'en') === 'en';
  const lexical = english ? lexicalGrounding(state.answer, sources) : null;
  if (lexical && lexical.unsupported.length === 0) {
    return { next: END, patch: { grounding: { grounded: true, unsupportedClaims: [] } } };
  }
  const toJudge = lexical ? lexical.unsupported.join(' ') : state.answer;

  let grounding;
  try {
    const { data, result } = await structuredChat(deps.llm, schema, {
      role: deps.settings.verifyRole,
      task: 'verify',
      signal: ctx.signal,
      messages: [
        { role: 'system', content: verifyPrompt() },
        { role: 'user', content: `SOURCES:\n${sources || '(none)'}\n\nANSWER:\n${toJudge}` },
      ],
    });
    track(state, result);
    // Rejecting requires a concrete unsupported claim; a bare "not grounded" from the 1.7B judge is noise.
    const claims = data.unsupportedClaims.filter((c) => c.trim().length > 0);
    grounding = { grounded: claims.length === 0, unsupportedClaims: claims };
  } catch (err) {
    if (err instanceof LlmAbortedError) throw err;
    // Fail open: the answer was generated under grounding instructions; availability wins over a judge glitch.
    ctx.log.warn({ errType: (err as Error).name }, 'grounding check failed, accepting answer');
    return { next: END };
  }

  if (grounding.grounded) return { next: END, patch: { grounding } };
  return ungrounded(state, ctx, grounding);
};

function ungrounded(state: Readonly<AgentState>, ctx: RunContext, grounding: Grounding): Transition {
  ctx.log.info({ unsupportedClaimCount: grounding.unsupportedClaims.length, attempt: state.attempts }, 'answer not grounded');
  ctx.emit({ type: 'revise', reason: 'ungrounded' });
  if (state.attempts === 0) return { next: 'generate', patch: { grounding, attempts: 1, answer: '' } };
  return { next: 'handoff', patch: { grounding, answer: '', handoffReason: 'ungrounded_answer' } };
}
