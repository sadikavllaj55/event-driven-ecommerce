import { z } from 'zod';
import { clarifyPrompt, transcript } from '../prompts.ts';
import { structuredChat } from '../structured.ts';
import { t } from '../i18n.ts';
import { LlmAbortedError } from '../../llm/router.ts';
import { END, languageOf, track, type AgentNode } from '../deps.ts';
import { escapeUntrustedData } from '../../guardrails/untrusted.ts';

const schema = z.object({
  question: z.string().min(1).max(300),
  options: z.array(z.string().min(1).max(60)).max(4),
});

export const clarify: AgentNode = async (state, deps, ctx) => {
  const language = languageOf(state);
  let question = t('clarify_fallback', language);
  let options: string[] = [];
  try {
    const history = transcript(state.input.history, 6, state.input.summary);
    const { data, result } = await structuredChat(deps.llm, schema, {
      role: 'router',
      task: 'clarify',
      signal: ctx.signal,
      options: { temperature: 0.3 },
      messages: [
        { role: 'system', content: clarifyPrompt(language) },
        {
          role: 'user',
          content: `${history ? `Conversation:\n${escapeUntrustedData(history)}\n\n` : ''}User: ${escapeUntrustedData(state.message)}\nDetected intent: ${state.classification?.intent}`,
        },
      ],
    });
    track(state, result);
    question = data.question.trim();
    options = data.options.map((o) => o.trim()).filter(Boolean);
  } catch (err) {
    if (err instanceof LlmAbortedError) throw err;
    ctx.log.warn({ errType: (err as Error).name }, 'clarify generation failed, using template');
  }
  const safeQuestion = deps.outputFilter.filter(question);
  const safeOptions = options.map((option) => deps.outputFilter.filter(option).text).filter(Boolean);
  const safe = Boolean(safeQuestion.text.trim()) && (await deps.outputFilter.isSafe?.([safeQuestion.text, ...safeOptions].join('\n'), ctx.signal) ?? true);
  if (!safe) {
    ctx.log.warn({ redactions: [...safeQuestion.redactions, 'unsafe_output'] }, 'clarification blocked by output guard');
    question = t('clarify_fallback', language);
    options = [];
  } else {
    question = safeQuestion.text;
    options = safeOptions;
  }
  ctx.emit({ type: 'token', text: question });
  ctx.emit({ type: 'clarify', question, options });
  return { next: END, patch: { answer: question, finishReason: 'clarify' } };
};
