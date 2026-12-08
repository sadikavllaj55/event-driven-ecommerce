import { randomUUID } from 'node:crypto';
import { Router, type Response } from 'express';
import { z } from 'zod';
import type { Assistant } from '../../agent/assistant.ts';
import type { AgentEvent } from '../../agent/types.ts';
import { ConversationNotFoundError, type ConversationContext, type ConversationStore } from '../../memory/conversationStore.ts';
import type { Logger } from '../../observability/logger.ts';
import { HttpError } from '../middleware/errors.ts';
import type { Semaphore } from '../../resilience/semaphore.ts';
import { tokenizePII } from '../../guardrails/pii.ts';
import { trace } from '@opentelemetry/api';
import type { AssistantMetrics } from '../../observability/metrics.ts';
import type { OnlineEvaluationService } from '../../evals/onlineEvaluation.ts';

export function chatBodySchema(maxMessageChars: number) {
  // No client-supplied history: the server owns conversation memory (Phase 7).
  return z.object({ message: z.string().trim().min(1).max(maxMessageChars), conversationId: z.uuid().optional() }).strict();
}

const HEARTBEAT_MS = 15_000;

function writeEvent(res: Response, event: AgentEvent): void {
  const { type, ...data } = event;
  res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
}

export interface ChatMemory {
  conversations: Pick<ConversationStore, 'open' | 'saveTurn'>;
  /** Long-term preference facts for the prompt (empty when the user hasn't opted in). */
  factsFor: (userId: string) => Promise<Record<string, string>>;
  /** Post-response work (summarization, preference learning); must not throw. */
  afterTurn: (turn: { userId: string; conversationId: string; userMessageId: string; message: string; log: Logger }) => void;
}

export function chatRouter(
  assistant: Pick<Assistant, 'run'>,
  maxMessageChars: number,
  memory?: ChatMemory,
  admission?: Semaphore,
  metrics?: AssistantMetrics,
  onlineEvaluation?: Pick<OnlineEvaluationService, 'sample'>,
): Router {
  const router = Router();
  const bodySchema = chatBodySchema(maxMessageChars);

  /** Streams the assistant's answer as Server-Sent Events (ADR 0004) and persists the turn. */
  router.post('/assistant/chat', async (req, res) => {
    const userId = req.ctx.userId;
    if (!userId) throw new HttpError(401, 'unauthorized', 'missing X-User-ID (requests must come through the API gateway)');
    const body = bodySchema.parse(req.body);
    const tokenized = tokenizePII(body.message);

    let conversation: ConversationContext = { conversationId: body.conversationId ?? randomUUID(), isNew: !body.conversationId, summary: '', turns: [] };
    let facts: Record<string, string> = {};
    if (memory) {
      try {
        [conversation, facts] = await Promise.all([memory.conversations.open(userId, body.conversationId), memory.factsFor(userId)]);
      } catch (err) {
        if (err instanceof ConversationNotFoundError) throw new HttpError(404, 'not_found', 'conversation not found');
        throw err;
      }
    }
    req.ctx.log = req.ctx.log.child({ conversationId: conversation.conversationId });

    // Backpressure: when the waiting line is full, reject before opening the stream.
    if (admission && admission.active >= admission.o.limit && admission.waiting >= admission.o.maxQueue) {
      const retryAfter = admission.retryAfterSeconds();
      res.setHeader('Retry-After', String(retryAfter));
      throw new HttpError(429, 'overloaded', `The assistant is busy; retry in about ${retryAfter}s`);
    }

    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    res.socket?.setNoDelay(true);

    const controller = new AbortController();
    // 'close' fires on client disconnect (or after we end); abort in-flight LLM/tool calls only in the former case.
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);

    const messageId = randomUUID();
    const traceId = trace.getActiveSpan()?.spanContext().traceId ?? null;
    const citations: unknown[] = [];
    let cards: unknown[] = [];
    let done: Extract<AgentEvent, { type: 'done' }> | undefined;
    try {
      const state = await assistant.run(
        {
          conversationId: conversation.conversationId,
          messageId,
          userId,
          message: tokenized.text,
          piiPlaceholders: tokenized.placeholders,
          history: conversation.turns,
          summary: conversation.summary,
          memory: facts,
        },
        (event) => {
          metrics?.record(event);
          if (event.type === 'citation') citations.push({ index: event.index, title: event.title, url: event.url });
          if (event.type === 'card') cards.push(event.card);
          if (event.type === 'revise') cards = [];
          if (event.type === 'done') done = event;
          writeEvent(res, event);
        },
        controller.signal,
        req.ctx.log,
      );

      if (memory && done && state.finishReason && state.finishReason !== 'aborted') {
        try {
          const { userMessageId } = await memory.conversations.saveTurn(userId, conversation, body.message, {
            messageId,
            answer: state.answer,
            intent: state.classification?.intent ?? null,
            finishReason: state.finishReason,
            toolCalls: state.tools.map((t) => ({ name: t.name, args: t.args, ok: t.ok, durationMs: t.durationMs })),
            citations,
            cards,
            models: done.models,
            promptVersion: state.promptVersion,
            latencyMs: done.latencyMs,
            tokensIn: done.usage.promptTokens,
            tokensOut: done.usage.completionTokens,
            traceId,
          });
          memory.afterTurn({ userId, conversationId: conversation.conversationId, userMessageId, message: tokenized.text, log: req.ctx.log });
          if (state.finishReason === 'answered' && onlineEvaluation) {
            setImmediate(() => {
              void onlineEvaluation
                .sample({
                  messageId,
                  intent: state.classification?.intent ?? null,
                  language: state.classification?.language ?? 'en',
                  promptVersion: state.promptVersion,
                })
                .catch((err: Error) => req.ctx.log.warn({ errType: err.name }, 'failed to sample online evaluation'));
            });
          }
        } catch (err) {
          // The user already has the answer; a persistence failure must not turn it into an error.
          req.ctx.log.error({ err }, 'failed to persist conversation turn');
        }
      }
    } finally {
      clearInterval(heartbeat);
      res.end();
    }
  });

  return router;
}
