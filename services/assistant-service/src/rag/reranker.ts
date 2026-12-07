import { z } from 'zod';
import type { LlmGateway, ModelRole } from '../llm/router.ts';
import { structuredChat } from '../agent/structured.ts';

export interface RerankCandidate {
  id: string;
  text: string;
}

export interface Reranker {
  readonly name: string;
  /** Returns a relevance score in [0, 1] per candidate id. */
  rerank(query: string, candidates: RerankCandidate[], signal?: AbortSignal): Promise<Map<string, number>>;
}

/** Cross-encoder via text-embeddings-inference (`bge-reranker-v2-m3`), POST /rerank. */
export class TeiReranker implements Reranker {
  readonly name = 'tei';
  readonly #url: string;
  constructor(url: string) {
    this.#url = url.replace(/\/$/, '');
  }

  async rerank(query: string, candidates: RerankCandidate[], signal?: AbortSignal): Promise<Map<string, number>> {
    const res = await fetch(`${this.#url}/rerank`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, texts: candidates.map((c) => c.text), truncate: true }),
      signal,
    });
    if (!res.ok) throw new Error(`reranker responded ${res.status}`);
    const scores = z.array(z.object({ index: z.number().int(), score: z.number() })).parse(await res.json());
    return new Map(scores.map((s) => [candidates[s.index].id, s.score]));
  }
}

const listwise = z.object({
  scores: z.array(z.object({ id: z.number().int(), relevance: z.number().int().min(0).max(3) })),
});

/** LLM-as-reranker fallback: one listwise structured call grading every passage 0–3. */
export class LlmReranker implements Reranker {
  readonly name = 'llm';
  readonly #llm: LlmGateway;
  readonly #role: ModelRole;
  constructor(llm: LlmGateway, role: ModelRole = 'router') {
    this.#llm = llm;
    this.#role = role;
  }

  async rerank(query: string, candidates: RerankCandidate[], signal?: AbortSignal): Promise<Map<string, number>> {
    const passages = candidates.map((c, i) => `[${i + 1}] ${c.text.slice(0, 900)}`).join('\n\n');
    const { data } = await structuredChat(this.#llm, listwise, {
      role: this.#role,
      task: 'rerank',
      signal,
      messages: [
        {
          role: 'system',
          content: `Grade how well each passage answers the question.
3 = directly answers it; 2 = contains part of the answer; 1 = same general topic but does not answer it; 0 = unrelated.
Return JSON {"scores": [{"id": <passage number>, "relevance": 0-3}, ...]} with one entry per passage.`,
        },
        { role: 'user', content: `QUESTION: ${query}\n\nPASSAGES:\n${passages}` },
      ],
    });
    const out = new Map<string, number>();
    for (const s of data.scores) {
      const c = candidates[s.id - 1];
      if (c) out.set(c.id, s.relevance / 3);
    }
    return out;
  }
}
