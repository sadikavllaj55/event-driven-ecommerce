import type { Message } from '../llm/router.ts';
import type { Logger } from '../observability/logger.ts';

export const INTENTS = [
  'order_status',
  'product_search',
  'product_question',
  'cart_favorites',
  'policy_question',
  'selling_help',
  'account_help',
  'complaint',
  'chitchat',
  'out_of_scope',
] as const;
export type Intent = (typeof INTENTS)[number];

export interface Slots {
  orderId: string | null;
  productId: string | null;
  productQuery: string | null;
}
export type SlotName = keyof Slots;

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
  finishReason?: FinishReason | null;
}

export interface KnowledgeChunk {
  id: string;
  title: string;
  content: string;
  url?: string;
  score: number;
}

export interface ToolTrace {
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  content: string;
  durationMs: number;
}

export interface Card {
  type: 'product' | 'order_timeline' | 'confirmation';
  data: unknown;
}

/** SSE event contract (ADR 0004). `revise` tells the client to discard tokens streamed so far for this message. */
export type AgentEvent =
  | { type: 'meta'; conversationId: string; messageId: string; promptVersion: string; schemaVersion: 1 }
  | { type: 'status'; message: string }
  | { type: 'token'; text: string }
  | { type: 'tool_call'; id: string; name: string; status: 'started' | 'succeeded' | 'failed' }
  | { type: 'card'; card: Card }
  | { type: 'citation'; index: number; title: string; url?: string; snippet: string }
  | { type: 'clarify'; question: string; options: string[] }
  | { type: 'handoff'; ticketId: string; reason: string }
  | { type: 'revise'; reason: string }
  | { type: 'error'; code: string; message: string; retryable: boolean }
  | {
      type: 'done';
      finishReason: FinishReason;
      intent: Intent | null;
      models: string[];
      usage: { promptTokens: number; completionTokens: number };
      steps: { node: string; ms: number }[];
      latencyMs: number;
      /** Server-side time to first token (null if no token was streamed). */
      ttftMs: number | null;
      cached: boolean;
    };

export type FinishReason = 'answered' | 'clarify' | 'handoff' | 'blocked' | 'error' | 'aborted';

export interface AgentInput {
  conversationId: string;
  messageId: string;
  userId: string;
  message: string;
  /** Request-local reversibility map; never included in model inputs or persistence. */
  piiPlaceholders?: Record<string, string>;
  /** Recent turns not covered by `summary` (server-side memory, Phase 7). */
  history: ChatTurn[];
  /** Rolling summary of older turns. */
  summary?: string;
  /** Opt-in long-term preference facts, label → value. */
  memory?: Record<string, string>;
}

export interface Classification {
  intent: Intent;
  confidence: number;
  language: string;
  wantsHuman: boolean;
  slots: Slots;
}

export interface Grounding {
  grounded: boolean;
  unsupportedClaims: string[];
}

export interface AgentState {
  input: AgentInput;
  message: string;
  /** Request-local PII mapping; never passed to the LLM or persisted. */
  piiPlaceholders: Record<string, string>;
  flags: string[];
  classification: Classification | null;
  /** English, self-contained query for retrieval/tools. */
  standaloneQuery: string | null;
  chunks: KnowledgeChunk[];
  tools: ToolTrace[];
  /** Conversation built for the agent model, including tool turns (reused by revisions). */
  agentMessages: Message[] | null;
  answer: string;
  attempts: number;
  grounding: Grounding | null;
  handoffReason: string | null;
  /** Node to continue with after a semantic-cache miss. */
  afterCache: string | null;
  cacheable: boolean;
  cached: boolean;
  refusal: 'out_of_scope' | 'injection' | null;
  finishReason: FinishReason | null;
  models: Set<string>;
  usage: { promptTokens: number; completionTokens: number };
  promptVersion: string;
  promptInstructions: string;
}

export interface RunContext {
  emit: (event: AgentEvent) => void;
  signal: AbortSignal;
  log: Logger;
}
