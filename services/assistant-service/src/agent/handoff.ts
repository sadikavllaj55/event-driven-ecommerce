import { randomUUID } from 'node:crypto';
import type { Outbox } from '../events/outbox.ts';
import type { ChatTurn, Intent } from './types.ts';

export interface HandoffRequest {
  userId: string;
  conversationId: string;
  reason: string;
  intent: Intent | null;
  language: string;
  transcript: ChatTurn[];
}

export interface HandoffService {
  requestHandoff(req: HandoffRequest): Promise<{ ticketId: string }>;
}

/**
 * Writes `assistant.handoff.requested` to the transactional outbox, so a handoff is durable even while
 * RabbitMQ is down. Consumers: Notification Service (emails support + user) and the support inbox (Phase 12).
 */
export class OutboxHandoffService implements HandoffService {
  readonly #outbox: Outbox;
  constructor(outbox: Outbox) {
    this.#outbox = outbox;
  }

  async requestHandoff(req: HandoffRequest): Promise<{ ticketId: string }> {
    const ticketId = randomUUID();
    await this.#outbox.enqueue('assistant.handoff.requested', {
      ticketId,
      requestedAt: new Date().toISOString(),
      ...req,
      transcript: req.transcript.slice(-20),
    });
    return { ticketId };
  }
}
