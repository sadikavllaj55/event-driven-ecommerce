import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';

export interface EmbeddingCache {
  getMany(model: string, texts: string[]): Promise<(number[] | null)[]>;
  setMany(model: string, entries: { text: string; vector: number[] }[]): Promise<void>;
}

/** Buffers from Redis may sit at an unaligned offset in Node's shared pool; copy before viewing as Float32. */
export function toFloat32(b: Buffer): Float32Array {
  return new Float32Array(new Uint8Array(b).buffer);
}

const key = (model: string, text: string) => `assistant:emb:${createHash('sha256').update(model).update('\0').update(text).digest('base64url')}`;

/** Exact-match embedding cache shared by replicas: Float32 binary (4 KB per bge-m3 vector), 7-day TTL. */
export class RedisEmbeddingCache implements EmbeddingCache {
  readonly #redis: Redis;
  readonly #ttlSeconds: number;
  constructor(redis: Redis, ttlSeconds = 7 * 24 * 3600) {
    this.#redis = redis;
    this.#ttlSeconds = ttlSeconds;
  }

  async getMany(model: string, texts: string[]): Promise<(number[] | null)[]> {
    if (texts.length === 0) return [];
    // Any cache problem degrades to a miss; it must never fail the request.
    const raw = await this.#redis.mgetBuffer(...texts.map((t) => key(model, t))).catch(() => texts.map(() => null));
    return raw.map((b) => (b && b.byteLength % 4 === 0 ? Array.from(toFloat32(b)) : null));
  }

  async setMany(model: string, entries: { text: string; vector: number[] }[]): Promise<void> {
    if (entries.length === 0) return;
    const pipeline = this.#redis.pipeline();
    for (const e of entries) pipeline.set(key(model, e.text), Buffer.from(new Float32Array(e.vector).buffer), 'EX', this.#ttlSeconds);
    await pipeline.exec().catch(() => {});
  }
}
