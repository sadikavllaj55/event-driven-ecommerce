import { z } from 'zod';
import { clarifyPrompt, transcript } from '../prompts.ts';
import { structuredChat } from '../structured.ts';
import { t } from '../i18n.ts';
import { LlmAbortedError } from '../../llm/router.ts';
import { END, languageOf, track, type AgentNode } from '../deps.ts';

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
          content: `${history ? `Conversation:\n${history}\n\n` : ''}User: ${state.message}\nDetected intent: ${state.classification?.intent}`,
        },
      ],
    });
    track(state, result);
    question = data.question.trim();
    options = data.options.map((o) => o.trim()).filter(Boolean);
  } catch (err) {
    if (err instanceof LlmAbortedError) throw err;
    ctx.log.warn({ err: (err as Error).message }, 'clarify generation failed, using template');
  }
  const { text } = deps.outputFilter.filter(question);
  ctx.emit({ type: 'token', text });
  ctx.emit({ type: 'clarify', question: text, options });
  return { next: END, patch: { answer: text, finishReason: 'clarify' } };
};
