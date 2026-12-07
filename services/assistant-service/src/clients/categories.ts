import type { Category, MarketplaceClient } from './marketplace.ts';

export interface CategoryEntry {
  id: string;
  name: string;
  slug: string;
  path: string;
  /** Names from the root down to this category (search documents include all ancestors). */
  lineage: string[];
}

/** Cached, flattened category tree shared by the tools and the product indexer. */
export class CategoryCatalog {
  readonly #client: MarketplaceClient;
  readonly #ttlMs: number;
  #cache: { at: number; entries: CategoryEntry[]; byId: Map<string, CategoryEntry> } | undefined;

  constructor(client: MarketplaceClient, ttlMs = 5 * 60_000) {
    this.#client = client;
    this.#ttlMs = ttlMs;
  }

  async entries(signal?: AbortSignal): Promise<CategoryEntry[]> {
    return (await this.#load(signal)).entries;
  }

  async lineage(categoryId: string | null | undefined, signal?: AbortSignal): Promise<string[]> {
    if (!categoryId) return [];
    return (await this.#load(signal)).byId.get(categoryId)?.lineage ?? [];
  }

  /** Small models guess names ("Women > Jackets"); matches exact path, then name/slug, then path suffix. */
  async resolve(input: string, signal?: AbortSignal): Promise<CategoryEntry | null> {
    const entries = await this.entries(signal);
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9>]+/g, ' ').trim();
    const wanted = norm(input);
    return (
      entries.find((c) => norm(c.path) === wanted) ??
      entries.find((c) => norm(c.name) === wanted || c.slug === input.toLowerCase()) ??
      entries.find((c) => norm(c.path).endsWith(wanted)) ??
      null
    );
  }

  async #load(signal?: AbortSignal) {
    if (!this.#cache || Date.now() - this.#cache.at > this.#ttlMs) {
      const entries: CategoryEntry[] = [];
      const walk = (nodes: Category[], lineage: string[]) => {
        for (const n of nodes) {
          const l = [...lineage, n.name];
          entries.push({ id: n.id, name: n.name, slug: n.slug, path: l.join(' > '), lineage: l });
          walk(n.children ?? [], l);
        }
      };
      walk(await this.#client.listCategories({ signal }), []);
      this.#cache = { at: Date.now(), entries, byId: new Map(entries.map((e) => [e.id, e])) };
    }
    return this.#cache;
  }
}
