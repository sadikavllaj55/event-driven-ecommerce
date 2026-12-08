import { END, languageOf, type AgentNode } from '../deps.ts';
import { t } from '../i18n.ts';

export const handoff: AgentNode = async (state, deps, ctx) => {
  const language = languageOf(state);
  const reason = state.handoffReason ?? 'unknown';
  try {
    const { ticketId } = await deps.handoff.requestHandoff({
      userId: state.input.userId,
      conversationId: state.input.conversationId,
      reason,
      intent: state.classification?.intent ?? null,
      language,
      transcript: [
        ...state.input.history.map(({ role, content }) => ({ role, content })),
        { role: 'user', content: state.message },
      ],
    });
    const text = t(reason === 'ungrounded_answer' || reason === 'empty_answer' || reason === 'no_data' ? 'unverified' : 'handoff', language);
    ctx.emit({ type: 'token', text });
    ctx.emit({ type: 'handoff', ticketId, reason });
    return { next: END, patch: { answer: text, finishReason: 'handoff' } };
  } catch (err) {
    ctx.log.error({ errType: (err as Error).name }, 'handoff failed');
    const text = t('error', language);
    ctx.emit({ type: 'token', text });
    return { next: END, patch: { answer: text, finishReason: 'error' } };
  }
};
