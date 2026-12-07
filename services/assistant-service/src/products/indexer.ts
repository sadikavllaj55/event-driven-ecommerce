import { createHash } from 'node:crypto';
import pgvector from 'pgvector';
import type pg from 'pg';
import { ServiceError, type MarketplaceClient, type Product } from '../clients/marketplace.ts';
import type { CategoryCatalog } from '../clients/categories.ts';
import type { Embedder } from '../rag/embedder.ts';
import type { Logger } from '../observability/logger.ts';
import { sanitize } from '../agent/tools/marketplace.ts';

type Queryable = Pick<pg.Pool | pg.PoolClient, 'query'>;

interface Prepared {
  p: Product;
  categories: string[];
  text: string;
  doc: Record<string, unknown>;
  hash: string;
}

const CONDITION: Record<string, string> = {
  new_with_tags: 'new with tags',
  new_without_tags: 'new without tags',
  very_good: 'very good condition',
  good: 'good condition',
  satisfactory: 'satisfactory condition',
};

/** Natural-language text that captures what a shopper would describe ("warm black wool coat for women"). */
export function productText(p: Product, categories: string[]): string {
  return [
    p.name,
    p.brand && `by ${p.brand}`,
    categories.length ? `Category: ${categories.join(' > ')}` : '',
    [p.gender && `for ${p.gender}`, p.color, p.material, CONDITION[p.condition] ?? p.condition, p.size && `size ${p.size}`].filter(Boolean).join(', '),
    sanitize(p.description, 300),
  ]
    .filter(Boolean)
    .join('. ');
}

export interface ProductIndexerOptions {
  client: MarketplaceClient;
  categories: CategoryCatalog;
  pool: pg.Pool;
  embedder: Embedder;
  logger: Logger;
  pageSize?: number;
}

/**
 * Keeps `product_embeddings` in sync with product-service: product.* events re-index one product
 * (fetching current state, so events are order-insensitive), and a periodic reconciliation backfills
 * and prunes anything missed. A content hash skips re-embedding unchanged products.
 */
export class ProductIndexer {
  readonly #o: Required<ProductIndexerOptions>;
  #reconciling = false;

  constructor(opts: ProductIndexerOptions) {
    this.#o = { pageSize: 100, ...opts };
  }

  async #prepare(p: Product): Promise<Prepared> {
    const categories = p.category_names.length ? p.category_names : await this.#o.categories.lineage(p.category_id);
    const text = productText(p, categories);
    const doc = { ...p, category_names: categories, description: sanitize(p.description, 300) };
    const hash = createHash('sha256').update(`${this.#o.embedder.model}\n${text}\n${p.price_cents}|${p.stock}|${p.image_url}|${p.original_price_cents ?? ''}`).digest('hex');
    return { p, categories, text, doc, hash };
  }

  async #upsert(db: Queryable, prepared: Prepared, embedding: number[]): Promise<void> {
    const { p, categories, doc, hash } = prepared;
    await db.query(
      `INSERT INTO product_embeddings (product_id, embedding, embedding_model, content_hash, price_cents, gender, condition, brand, category_names, doc, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
       ON CONFLICT (product_id) DO UPDATE SET embedding = EXCLUDED.embedding, embedding_model = EXCLUDED.embedding_model,
         content_hash = EXCLUDED.content_hash, price_cents = EXCLUDED.price_cents, gender = EXCLUDED.gender,
         condition = EXCLUDED.condition, brand = EXCLUDED.brand, category_names = EXCLUDED.category_names,
         doc = EXCLUDED.doc, updated_at = now()`,
      [p.id, pgvector.toSql(embedding), this.#o.embedder.model, hash, p.price_cents, p.gender || null, p.condition || null, p.brand || null, categories, doc],
    );
  }

  /** Re-indexes one product from its current state; removes it if it's gone or no longer active. */
  async indexOne(productId: string, db: Queryable = this.#o.pool): Promise<'indexed' | 'unchanged' | 'removed'> {
    let p: Product;
    try {
      p = await this.#o.client.getProduct(productId);
    } catch (err) {
      if (err instanceof ServiceError && err.status === 404) return this.#remove(db, productId);
      throw err;
    }
    if (p.status !== 'active') return this.#remove(db, productId);
    const prepared = await this.#prepare(p);
    const { rows } = await db.query<{ content_hash: string }>('SELECT content_hash FROM product_embeddings WHERE product_id = $1', [productId]);
    if (rows[0]?.content_hash === prepared.hash) return 'unchanged';
    const [embedding] = await this.#o.embedder.embed([prepared.text]);
    await this.#upsert(db, prepared, embedding);
    return 'indexed';
  }

  async #remove(db: Queryable, productId: string): Promise<'removed'> {
    await db.query('DELETE FROM product_embeddings WHERE product_id = $1', [productId]);
    return 'removed';
  }

  /** Full pass over active products: embeds new/changed ones in batches, prunes ones no longer active. */
  async reconcile(): Promise<{ scanned: number; indexed: number; removed: number; ms: number } | null> {
    if (this.#reconciling) return null;
    this.#reconciling = true;
    const start = performance.now();
    const seen = new Set<string>();
    let indexed = 0;
    try {
      for (let page = 1; ; page++) {
        const { products } = await this.#o.client.listProducts(page, this.#o.pageSize);
        if (products.length === 0) break;
        const prepared = await Promise.all(products.map((p) => this.#prepare(p)));
        prepared.forEach((x) => seen.add(x.p.id));
        const { rows } = await this.#o.pool.query<{ product_id: string; content_hash: string }>(
          'SELECT product_id, content_hash FROM product_embeddings WHERE product_id = ANY($1::uuid[])',
          [prepared.map((x) => x.p.id)],
        );
        const known = new Map(rows.map((r) => [r.product_id, r.content_hash]));
        const changed = prepared.filter((x) => known.get(x.p.id) !== x.hash);
        if (changed.length) {
          const vectors = await this.#o.embedder.embed(changed.map((x) => x.text));
          for (const [i, x] of changed.entries()) await this.#upsert(this.#o.pool, x, vectors[i]);
          indexed += changed.length;
        }
        if (products.length < this.#o.pageSize) break;
      }
      // Prune only after a complete pass, so a partial failure never deletes valid rows.
      const removed = await this.#o.pool.query('DELETE FROM product_embeddings WHERE NOT (product_id = ANY($1::uuid[]))', [[...seen]]);
      const result = { scanned: seen.size, indexed, removed: removed.rowCount ?? 0, ms: Math.round(performance.now() - start) };
      this.#o.logger.info(result, 'product index reconciled');
      return result;
    } finally {
      this.#reconciling = false;
    }
  }
}
