import { z } from 'zod';
import { CircuitBreaker } from '../resilience/circuitBreaker.ts';

/** Thrown for non-2xx responses; `status` lets tools distinguish not-found from outages. */
export class ServiceError extends Error {
  readonly status: number;
  readonly service: string;
  constructor(service: string, status: number, message: string) {
    super(`${service} responded ${status}: ${message}`);
    this.service = service;
    this.status = status;
  }
}

// Response schemas: zod strips unknown fields, so only what the assistant needs ever reaches the model.
const product = z.object({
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
export type Product = z.infer<typeof product>;

const pagedProducts = z.object({ products: z.array(product).nullable().transform((v) => v ?? []), total: z.number().int(), page: z.number().int(), limit: z.number().int() });
export type PagedProducts = z.infer<typeof pagedProducts>;

const searchResults = z.object({ products: z.array(product), total: z.number().int(), page: z.number().int(), limit: z.number().int() });
export type SearchResults = z.infer<typeof searchResults>;

const orderItem = z.object({ product_id: z.string(), quantity: z.number().int(), price_cents: z.number().int(), status: z.string().optional() });
const order = z.object({
  id: z.string(),
  buyer_id: z.string(),
  status: z.string(),
  total_cents: z.number().int(),
  items: z.array(orderItem).nullable().transform((v) => v ?? []),
  created_at: z.string(),
});
export type Order = z.infer<typeof order>;

const cart = z.object({
  items: z
    .array(z.object({ product_id: z.string(), quantity: z.number().int(), price_cents: z.number().int() }))
    .nullable()
    .transform((v) => v ?? []),
});
export type Cart = z.infer<typeof cart>;

interface CategoryNode {
  id: string;
  name: string;
  slug: string;
  children?: CategoryNode[];
}
const category: z.ZodType<CategoryNode> = z.lazy(() =>
  z.object({ id: z.string(), name: z.string(), slug: z.string(), children: z.array(category).optional() }),
);
export type Category = CategoryNode;

export interface SearchParams {
  q?: string;
  category?: string;
  brand?: string;
  condition?: string;
  gender?: string;
  minPriceCents?: number;
  maxPriceCents?: number;
  sort?: 'newest' | 'cheapest' | 'most_expensive';
  limit?: number;
}

export interface ServiceUrls {
  product: string;
  order: string;
  cart: string;
}

export interface CallOptions {
  signal?: AbortSignal;
  userId?: string;
}

/** Typed client for the marketplace services (internal network, identity via X-User-ID). */
export class MarketplaceClient {
  readonly #urls: ServiceUrls;
  readonly #fetch: typeof fetch;
  // One breaker per service: an outage fails fast instead of every tool call waiting for its timeout.
  readonly #breakers: Record<keyof ServiceUrls, CircuitBreaker>;

  constructor(urls: ServiceUrls, fetchImpl: typeof fetch = fetch) {
    this.#urls = urls;
    this.#fetch = fetchImpl;
    const isFailure = (err: unknown) => !(err instanceof ServiceError && err.status < 500) && (err as Error).name !== 'AbortError';
    this.#breakers = {
      product: new CircuitBreaker({ name: 'product-service', isFailure }),
      order: new CircuitBreaker({ name: 'order-service', isFailure }),
      cart: new CircuitBreaker({ name: 'cart-service', isFailure }),
    };
  }

  circuits() {
    return Object.values(this.#breakers).map((b) => b.snapshot());
  }

  searchProducts(p: SearchParams, o: CallOptions = {}): Promise<SearchResults> {
    const qs = new URLSearchParams();
    const set = (k: string, v: string | number | undefined) => v !== undefined && v !== '' && qs.set(k, String(v));
    set('q', p.q);
    set('category', p.category);
    set('brand', p.brand);
    set('condition', p.condition);
    set('gender', p.gender);
    set('min_price', p.minPriceCents);
    set('max_price', p.maxPriceCents);
    set('sort', p.sort);
    set('limit', p.limit);
    return this.#call('product', `/products/search?${qs}`, searchResults, o);
  }

  /** Active products from Postgres (source of truth), for index backfills. */
  listProducts(page: number, limit: number, o: CallOptions = {}): Promise<PagedProducts> {
    return this.#call('product', `/products?page=${page}&limit=${limit}`, pagedProducts, o);
  }

  getProduct(id: string, o: CallOptions = {}): Promise<Product> {
    return this.#call('product', `/products/${encodeURIComponent(id)}`, product, o);
  }

  listCategories(o: CallOptions = {}): Promise<Category[]> {
    return this.#call('product', '/categories', z.array(category), o);
  }

  publicSettings(o: CallOptions = {}): Promise<Record<string, unknown>> {
    return this.#call('product', '/settings/public', z.record(z.string(), z.unknown()), o);
  }

  listFavorites(o: CallOptions): Promise<Product[]> {
    return this.#call('product', '/favorites', z.array(product).nullable().transform((v) => v ?? []), o);
  }

  addFavorite(productId: string, o: CallOptions): Promise<unknown> {
    return this.#call('product', `/favorites/${encodeURIComponent(productId)}`, z.unknown(), { ...o, method: 'POST' });
  }

  removeFavorite(productId: string, o: CallOptions): Promise<unknown> {
    return this.#call('product', `/favorites/${encodeURIComponent(productId)}`, z.unknown(), { ...o, method: 'DELETE' });
  }

  listOrders(o: CallOptions): Promise<Order[]> {
    return this.#call('order', '/orders', z.array(order).nullable().transform((v) => v ?? []), o);
  }

  getOrder(id: string, o: CallOptions): Promise<Order> {
    return this.#call('order', `/orders/${encodeURIComponent(id)}`, order, o);
  }

  getCart(o: CallOptions): Promise<Cart> {
    return this.#call('cart', '/cart', cart, o);
  }

  addToCart(productId: string, quantity: number, o: CallOptions): Promise<Cart> {
    return this.#call('cart', '/cart/items', cart, { ...o, method: 'POST', body: { product_id: productId, quantity } });
  }

  #call<S extends z.ZodType>(
    service: keyof ServiceUrls,
    path: string,
    schema: S,
    o: CallOptions & { method?: string; body?: unknown },
  ): Promise<z.infer<S>> {
    return this.#breakers[service].exec(() => this.#request(service, path, schema, o));
  }

  async #request<S extends z.ZodType>(
    service: keyof ServiceUrls,
    path: string,
    schema: S,
    o: CallOptions & { method?: string; body?: unknown },
  ): Promise<z.infer<S>> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (o.userId) headers['x-user-id'] = o.userId;
    if (o.body !== undefined) headers['content-type'] = 'application/json';
    const res = await this.#fetch(`${this.#urls[service]}${path}`, {
      method: o.method ?? 'GET',
      headers,
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
      signal: o.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      let message = res.statusText;
      try {
        message = (JSON.parse(text) as { error?: string }).error ?? message;
      } catch {}
      throw new ServiceError(service, res.status, message);
    }
    return schema.parse(text ? JSON.parse(text) : null);
  }
}
