import { Ollama } from 'ollama';
import { OllamaHostPool } from '../llm/hostPool.ts';
import type { EmbeddingCache } from './embeddingCache.ts';

export interface Embedder {
  readonly model: string;
  embed(texts: string[], signal?: AbortSignal): Promise<number[][]>;
  embedQuery(text: string, signal?: AbortSignal): Promise<number[]>;
}

/**
 * bge-m3 via Ollama `/api/embed`, batched and routed through the host pool. Repeated texts are served
 * from an in-process LRU (queries) and a shared exact-match cache (Redis), so only misses reach Ollama.
 */
export class OllamaEmbedder implements Embedder {
  readonly model: string;
  readonly #pool: OllamaHostPool;
  readonly #shared: EmbeddingCache | undefined;
  readonly #cache = new Map<string, number[]>();
  readonly #cacheSize: number;
  readonly #batchSize: number;

  constructor(opts: { host: string | OllamaHostPool; model: string; cacheSize?: number; batchSize?: number; cache?: EmbeddingCache }) {
    this.#pool = typeof opts.host === 'string' ? new OllamaHostPool([opts.host]) : opts.host;
    this.#shared = opts.cache;
    this.model = opts.model;
    this.#cacheSize = opts.cacheSize ?? 500;
    this.#batchSize = opts.batchSize ?? 16;
  }

  async embed(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    const cached = this.#shared ? await this.#shared.getMany(this.model, texts) : texts.map(() => null);
    const missing = texts.map((t, i) => (cached[i] ? -1 : i)).filter((i) => i >= 0);
    const fresh: number[][] = [];
    for (let i = 0; i < missing.length; i += this.#batchSize) {
      const batch = missing.slice(i, i + this.#batchSize).map((j) => texts[j]);
      const { embeddings } = await this.#pool.exec((host) => {
        const client = new Ollama({ host, fetch: (input, init) => fetch(input, { ...init, signal: signal ?? init?.signal }) });
        return client.embed({ model: this.model, input: batch });
      });
      fresh.push(...embeddings);
    }
    await this.#shared?.setMany(this.model, missing.map((j, k) => ({ text: texts[j], vector: fresh[k] })));
    return texts.map((_, i) => cached[i] ?? fresh[missing.indexOf(i)]);
  }

  async embedQuery(text: string, signal?: AbortSignal): Promise<number[]> {
    const key = text.trim().toLowerCase();
    const hit = this.#cache.get(key);
    if (hit) {
      this.#cache.delete(key);
      this.#cache.set(key, hit);
      return hit;
    }
    const [vector] = await this.embed([text], signal);
    this.#cache.set(key, vector);
    if (this.#cache.size > this.#cacheSize) this.#cache.delete(this.#cache.keys().next().value!);
    return vector;
  }
}
