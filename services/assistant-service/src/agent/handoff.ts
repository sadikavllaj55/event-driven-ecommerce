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
