import pgvector from 'pgvector';
import type pg from 'pg';
import type { KnowledgeChunk } from '../agent/types.ts';
import type { Logger } from '../observability/logger.ts';
import type { Embedder } from './embedder.ts';
import type { Reranker } from './reranker.ts';
import type { Retriever, RetrieveOptions } from './retriever.ts';

export interface HybridRetrieverOptions {
  pool: pg.Pool;
  embedder: Embedder;
  reranker?: Reranker;
  logger: Logger;
  /** Candidates fetched from each of vector and keyword search. */
  candidatesPerMethod?: number;
  /** Fused candidates sent to the reranker. */
  rerankTop?: number;
  rrfK?: number;
  /** Reranker relevance below this is dropped, so off-topic questions retrieve nothing (→ handoff). */
  minRelevance?: number;
  /** Without a reranker: candidates need at least this cosine similarity… */
  minSimilarity?: number;
  /** …and must be within this distance of the best candidate's similarity. */
  similarityWindow?: number;
}

interface Row {
  id: string;
  heading: string;
  content: string;
  title: string;
  url: string | null;
  slug: string;
  similarity?: number;
}

const COLUMNS = `c.id, c.heading, c.content, d.title, d.url, d.slug`;
const FILTERS = `d.lang = ANY($2::text[]) AND d.audience = ANY($3::text[]) AND ($4::int IS NULL OR d.updated_at >= current_date - $4::int)`;

/** Reciprocal Rank Fusion: score = Σ 1 / (k + rank). Robust to the incomparable scales of BM25 and cosine. */
export function reciprocalRankFusion(lists: string[][], k = 60): Map<string, number> {
  const scores = new Map<string, number>();
  for (const list of lists) list.forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank + 1)));
  return new Map([...scores].sort((a, b) => b[1] - a[1]));
}

/** pgvector cosine + Postgres full-text (OR of stemmed terms), fused with RRF, then reranked and thresholded. */
export class HybridRetriever implements Retriever {
  readonly #o: Required<Omit<HybridRetrieverOptions, 'reranker'>> & { reranker?: Reranker };

  constructor(opts: HybridRetrieverOptions) {
    // Thresholds calibrated with `npm run kb:eval` (bge-m3): answerable questions score 0.46–0.81,
    // clearly unrelated ones < 0.42; in-domain partial matches are left to generation + verification.
    this.#o = { candidatesPerMethod: 20, rerankTop: 8, rrfK: 60, minRelevance: 0.5, minSimilarity: 0.42, similarityWindow: 0.2, ...opts };
  }

  async retrieve(query: string, opts: RetrieveOptions): Promise<KnowledgeChunk[]> {
    const { pool, embedder, candidatesPerMethod: n } = this.#o;
    const langs = [...new Set(['en', opts.language])];
    const audiences = opts.audience ? ['all', opts.audience] : ['all', 'buyer', 'seller'];
    const params = [langs, audiences, opts.maxAgeDays ?? null, n];

    const vector = pgvector.toSql(await embedder.embedQuery(query, opts.signal));
    const [vec, kw] = await Promise.all([
      pool.query<Row>(
        `SELECT ${COLUMNS}, 1 - (c.embedding <=> $1) AS similarity
         FROM kb_chunks c JOIN kb_documents d ON d.id = c.document_id
         WHERE ${FILTERS} ORDER BY c.embedding <=> $1 LIMIT $5`,
        [vector, ...params],
      ),
      // OR semantics: plainto_tsquery ANDs every term, which misses most natural-language questions.
      // Similarity is computed for keyword hits too, so every candidate can be gated the same way.
      pool.query<Row>(
        `WITH q AS (SELECT NULLIF(replace(plainto_tsquery('english', $6)::text, '&', '|'), '')::tsquery AS tsq)
         SELECT ${COLUMNS}, 1 - (c.embedding <=> $1) AS similarity
         FROM kb_chunks c JOIN kb_documents d ON d.id = c.document_id, q
         WHERE q.tsq IS NOT NULL AND c.tsv @@ q.tsq AND ${FILTERS}
         ORDER BY ts_rank_cd(c.tsv, q.tsq) DESC LIMIT $5`,
        [vector, ...params, query],
      ),
    ]);

    const rows = new Map<string, Row>();
    for (const r of [...vec.rows, ...kw.rows]) rows.set(r.id, { ...rows.get(r.id), ...r });
    const fused = reciprocalRankFusion([vec.rows.map((r) => r.id), kw.rows.map((r) => r.id)], this.#o.rrfK);
    const top = [...fused.keys()].slice(0, this.#o.rerankTop).map((id) => rows.get(id)!);
    if (top.length === 0) return [];

    const scored = await this.#score(query, top, opts.signal);
    const result = scored
      .filter((s) => s.score >= this.#o.minRelevance)
      .sort((a, b) => b.score - a.score)
      .slice(0, opts.k)
      .map(({ row, score }) => ({ id: row.id, title: `${row.title} › ${row.heading}`, content: row.content, url: row.url ?? undefined, score }));
    this.#o.logger.debug(
      { query, vectorHits: vec.rowCount, keywordHits: kw.rowCount, kept: result.map((r) => `${r.title} (${r.score.toFixed(2)})`) },
      'kb retrieval',
    );
    return result;
  }

  async #score(query: string, rows: Row[], signal: AbortSignal): Promise<{ row: Row; score: number }[]> {
    const { reranker } = this.#o;
    if (reranker) {
      try {
        const scores = await reranker.rerank(query, rows.map((r) => ({ id: r.id, text: `${r.title} › ${r.heading}\n${r.content}` })), signal);
        return rows.map((row) => ({ row, score: scores.get(row.id) ?? 0 }));
      } catch (err) {
        if (signal.aborted) throw err;
        this.#o.logger.warn({ err: (err as Error).message, reranker: reranker.name }, 'reranker failed, falling back to similarity');
      }
    }
    // No reranker (or it failed): keep RRF order, gated by absolute and relative similarity.
    const best = Math.max(...rows.map((r) => r.similarity ?? 0));
    const floor = Math.max(this.#o.minSimilarity, best - this.#o.similarityWindow);
    return rows.map((row, i) => ({ row, score: (row.similarity ?? 0) >= floor ? 1 - i * 0.01 : 0 }));
  }
}
