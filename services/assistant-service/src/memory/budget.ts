import { estimateTokens } from '../rag/markdown.ts';
import type { ChatTurn, KnowledgeChunk } from '../agent/types.ts';

export { estimateTokens };

/**
 * Hard token limits per prompt part, sized for an 8k context (ADR 0006) with ~1.2k reserved for the answer.
 * The agent never sends more than the sum of these; each part degrades independently.
 */
export const TOKEN_BUDGET = {
  system: 1_400,
  memory: 150,
  summary: 350,
  history: 1_500,
  context: 1_800,
  toolResults: 1_400,
  userMessage: 550,
} as const;

export const CONTEXT_WINDOW = 8_192;
export const ANSWER_RESERVE = 1_024;

export function truncateToTokens(text: string, tokens: number): string {
  const max = tokens * 4;
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** Keeps the newest turns that fit; a single oversized turn is truncated rather than dropped. */
export function fitHistory(turns: ChatTurn[], budget: number = TOKEN_BUDGET.history): ChatTurn[] {
  const kept: ChatTurn[] = [];
  let used = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const cost = estimateTokens(turns[i].content) + 4;
    if (used + cost > budget) {
      if (kept.length === 0) kept.unshift({ ...turns[i], content: truncateToTokens(turns[i].content, budget - 4) });
      break;
    }
    kept.unshift(turns[i]);
    used += cost;
  }
  return kept;
}

/** Keeps the best-ranked chunks that fit (input is already ordered by relevance). */
export function fitChunks(chunks: KnowledgeChunk[], budget: number = TOKEN_BUDGET.context): KnowledgeChunk[] {
  const kept: KnowledgeChunk[] = [];
  let used = 0;
  for (const c of chunks) {
    const cost = estimateTokens(c.title) + estimateTokens(c.content) + 10;
    if (used + cost > budget) break;
    kept.push(c);
    used += cost;
  }
  return kept;
}
