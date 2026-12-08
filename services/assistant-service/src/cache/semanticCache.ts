import type { Redis } from 'ioredis';
import type { Embedder } from '../rag/embedder.ts';
import { toFloat32 } from '../rag/embeddingCache.ts';

export interface CachedAnswer {
  question: string;
  intent: string;
  language: string;
  answer: string;
  citations: { index: number; title: string; url?: string; snippet: string }[];
  similarity: number;
}

interface Entry {
  q: string;
  v: string; // base64 Float32
  a: string;
  c: CachedAnswer['citations'];
  i: string;
  l: string;
  t: number;
}

const cosine = (a: Float32Array, b: number[]) => {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < b.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / Math.sqrt(na * nb);
};

export interface SemanticCacheOptions {
  redis: Redis;
  embedder: Embedder;
  /** Changes whenever cached answers could become wrong (prompt version + knowledge-base checksum). */
  namespace: (promptVersion?: string) => Promise<string>;
  /**
   * Measured with bge-m3: different questions score up to 0.88 ("sell" vs "buy an item") while real
   * paraphrases score 0.67–0.92, so only near-identical wording (≥ 0.95) is served from cache.
   */
  threshold?: number;
  maxEntriesPerBucket?: number;
  ttlSeconds?: number;
}

/**
 * Answer cache for non-personal intents (policy/how-to). One Redis list per namespace holds up to
 * 1,000 entries; lookup is a brute-force cosine scan (≈ 2 ms for 1,000 × 1024 floats).
 */
export class SemanticCache {
  readonly #o: Required<SemanticCacheOptions>;
  constructor(o: SemanticCacheOptions) {
    this.#o = { threshold: 0.95, maxEntriesPerBucket: 1_000, ttlSeconds: 24 * 3600, ...o };
  }

  // One bucket per namespace: lookup runs before classification (no LLM on a hit), so intent and
  // language aren't known yet; entries carry them and only cacheable intents are ever stored.
  async #key(promptVersion?: string) {
    return `assistant:scache:${await this.#o.namespace(promptVersion)}`;
  }

  async lookup(question: string, signal?: AbortSignal, promptVersion?: string): Promise<CachedAnswer | null> {
    const [raw, vector] = await Promise.all([
      this.#o.redis.lrange(await this.#key(promptVersion), 0, -1),
      this.#o.embedder.embedQuery(question, signal),
    ]);
    let best: { e: Entry; s: number } | null = null;
    for (const item of raw) {
      const e = JSON.parse(item) as Entry;
      const s = cosine(toFloat32(Buffer.from(e.v, 'base64')), vector);
      if (!best || s > best.s) best = { e, s };
    }
    if (!best || best.s < this.#o.threshold) return null;
    return { question: best.e.q, intent: best.e.i, language: best.e.l, answer: best.e.a, citations: best.e.c, similarity: best.s };
  }

  async store(
    question: string,
    scope: { language: string; intent: string },
    answer: string,
    citations: CachedAnswer['citations'],
    promptVersion?: string,
  ): Promise<void> {
    const key = await this.#key(promptVersion);
    const vector = await this.#o.embedder.embedQuery(question);
    const entry: Entry = { q: question, v: Buffer.from(new Float32Array(vector).buffer).toString('base64'), a: answer, c: citations, i: scope.intent, l: scope.language, t: Date.now() };
    await this.#o.redis
      .multi()
      .lpush(key, JSON.stringify(entry))
      .ltrim(key, 0, this.#o.maxEntriesPerBucket - 1)
      .expire(key, this.#o.ttlSeconds)
      .exec();
  }
}
