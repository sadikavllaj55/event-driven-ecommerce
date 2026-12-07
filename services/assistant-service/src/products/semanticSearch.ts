import pgvector from 'pgvector';
import type pg from 'pg';
import { z } from 'zod';
import type { Product } from '../clients/marketplace.ts';
import type { Embedder } from '../rag/embedder.ts';

export interface SemanticFilters {
  gender?: string;
  condition?: string;
  brand?: string;
  minPriceCents?: number;
  maxPriceCents?: number;
  /** Matches any level of the category lineage (like the keyword index). */
  categoryName?: string;
}

const doc = z.object({
  id: z.string(),
  seller_id: z.string().optional(),
  seller_name: z.string().optional().default(''),
  name: z.string(),
  description: z.string().optional().default(''),
  price_cents: z.number().int(),
  original_price_cents: z.number().int().nullable().optional(),
  stock: z.number().int().optional().default(0),
  gender: z.string().optional().default(''),
  brand: z.string().optional().default(''),
  condition: z.string().optional().default(''),
  material: z.string().optional().default(''),
  color: z.string().optional().default(''),
  size: z.string().optional().default(''),
  category_id: z.string().nullable().optional(),
  category_names: z.array(z.string()).optional().default([]),
  status: z.string().optional().default('active'),
  image_url: z.string().optional().default(''),
  images: z.array(z.object({ image_url: z.string() })).nullable().optional(),
});

/** Vector search over `product_embeddings` with the same structured filters as keyword search. */
export class ProductSemanticSearch {
  readonly #pool: pg.Pool;
  readonly #embedder: Embedder;
  readonly #minSimilarity: number;

  constructor(opts: { pool: pg.Pool; embedder: Embedder; minSimilarity?: number }) {
    this.#pool = opts.pool;
    this.#embedder = opts.embedder;
    this.#minSimilarity = opts.minSimilarity ?? 0.45;
  }

  async search(query: string, f: SemanticFilters, limit: number, signal?: AbortSignal): Promise<{ product: Product; similarity: number }[]> {
    const vector = pgvector.toSql(await this.#embedder.embedQuery(query, signal));
    const { rows } = await this.#pool.query<{ doc: unknown; similarity: number }>(
      `SELECT doc, 1 - (embedding <=> $1) AS similarity FROM product_embeddings
       WHERE ($2::text IS NULL OR gender = $2)
         AND ($3::text IS NULL OR condition = $3)
         AND ($4::text IS NULL OR lower(brand) = lower($4))
         AND ($5::int IS NULL OR price_cents >= $5)
         AND ($6::int IS NULL OR price_cents <= $6)
         AND ($7::text IS NULL OR lower($7) = ANY(SELECT lower(n) FROM unnest(category_names) n))
       ORDER BY embedding <=> $1 LIMIT $8`,
      [vector, f.gender ?? null, f.condition ?? null, f.brand ?? null, f.minPriceCents ?? null, f.maxPriceCents ?? null, f.categoryName ?? null, limit],
    );
    return rows.filter((r) => r.similarity >= this.#minSimilarity).map((r) => ({ product: doc.parse(r.doc), similarity: r.similarity }));
  }
}
