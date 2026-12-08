import { z } from 'zod';
import { ServiceError, type Category, type MarketplaceClient, type Order, type Product } from '../../clients/marketplace.ts';
import type { HandoffService } from '../handoff.ts';
import { CategoryCatalog } from '../../clients/categories.ts';
import { reciprocalRankFusion } from '../../rag/hybridRetriever.ts';
import type { ProductSemanticSearch } from '../../products/semanticSearch.ts';
import { defineTool, ToolInputError, type AgentTool, type ToolContext } from './registry.ts';
import { redactPII } from '../../guardrails/pii.ts';

// ---------- formatting helpers (facts are computed here, not by the model) ----------

const eur = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' });
export const money = (cents: number) => eur.format(cents / 100);

const CONDITIONS = ['new_with_tags', 'new_without_tags', 'very_good', 'good', 'satisfactory'] as const;
const CONDITION_LABEL: Record<string, string> = {
  new_with_tags: 'New with tags',
  new_without_tags: 'New without tags',
  very_good: 'Very good',
  good: 'Good',
  satisfactory: 'Satisfactory',
};
const GENDERS = ['women', 'men', 'unisex', 'kids'] as const;
const ORDER_STATUSES = ['pending', 'stock_reserved', 'paid', 'failed', 'payment_failed'] as const;

const SCAN_LIMIT = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const productId = z.string().regex(UUID, 'must be a product id (UUID) from a previous tool result').describe('Product id (UUID) from search results');

/** Listing text is user-generated and untrusted: strip markup and cap length before it reaches the model. */
export function sanitize(text: string, max: number): string {
  const clean = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

const listingText = (text: string | null | undefined, max: number) => (text ? redactPII(sanitize(text, max)).text || undefined : undefined);
const isAvailable = (p: Product) => p.status === 'active' && p.stock > 0;

export function productSummary(p: Product, detailed = false) {
  return {
    id: p.id,
    name: listingText(p.name, 120),
    brand: listingText(p.brand, 80),
    price: money(p.price_cents),
    originalPrice: p.original_price_cents ? money(p.original_price_cents) : undefined,
    condition: CONDITION_LABEL[p.condition] ?? listingText(p.condition, 80),
    size: listingText(p.size, 40),
    color: listingText(p.color, 60),
    gender: listingText(p.gender, 40),
    categories: p.category_names.length ? p.category_names.map((name) => listingText(name, 80)).filter((name): name is string => Boolean(name)) : undefined,
    available: isAvailable(p),
    url: `/products/${p.id}`,
    ...(detailed
      ? { material: listingText(p.material, 80), seller: listingText(p.seller_name, 120), description: listingText(p.description, 400) }
      : {}),
  };
}

function productCard(p: Product) {
  return {
    id: p.id,
    name: listingText(p.name, 120),
    brand: listingText(p.brand, 80),
    price: money(p.price_cents),
    priceCents: p.price_cents,
    imageUrl: p.image_url || p.images?.[0]?.image_url || null,
    condition: CONDITION_LABEL[p.condition] ?? listingText(p.condition, 80),
    size: listingText(p.size, 40) ?? null,
    available: isAvailable(p),
    url: `/products/${p.id}`,
  };
}

const productsCard = (products: Product[]) =>
  products.length ? { type: 'product' as const, data: { products: products.map(productCard) } } : undefined;

const STATUS_LABEL: Record<string, string> = {
  pending: 'Processing',
  stock_reserved: 'Item reserved, waiting for payment',
  paid: 'Confirmed and paid',
  failed: 'Cancelled: an item was unavailable',
  payment_failed: 'Cancelled: payment failed',
};

const STATUS_EXPLANATION: Record<string, string> = {
  pending: 'The order was placed and we are reserving the items.',
  stock_reserved: 'The items are reserved and the payment is being processed.',
  paid: 'Payment succeeded and the order is confirmed. Shipping and tracking details are not available through the assistant.',
  failed: 'An item was no longer available, so the order was cancelled automatically. No payment was taken.',
  payment_failed: 'The payment did not go through, so the reserved items were released and the order was cancelled. You were not charged.',
};

type StepState = 'done' | 'current' | 'failed' | 'skipped' | 'pending';

/** Maps the order saga state (order → inventory → payment) to a UI timeline. */
export function orderTimeline(status: string): { step: string; label: string; state: StepState }[] {
  const steps = [
    { step: 'placed', label: 'Order placed' },
    { step: 'stock', label: 'Items reserved' },
    { step: 'payment', label: 'Payment' },
    { step: 'confirmed', label: 'Confirmed' },
  ];
  const states: Record<string, StepState[]> = {
    pending: ['done', 'current', 'pending', 'pending'],
    stock_reserved: ['done', 'done', 'current', 'pending'],
    paid: ['done', 'done', 'done', 'done'],
    failed: ['done', 'failed', 'skipped', 'skipped'],
    payment_failed: ['done', 'done', 'failed', 'skipped'],
  };
  const row = states[status] ?? ['done', 'pending', 'pending', 'pending'];
  return steps.map((s, i) => ({ ...s, state: row[i] }));
}

async function productNames(client: MarketplaceClient, ids: string[], signal: AbortSignal): Promise<Map<string, Product>> {
  const unique = [...new Set(ids)].slice(0, 20);
  const results = await Promise.allSettled(unique.map((id) => client.getProduct(id, { signal })));
  const map = new Map<string, Product>();
  results.forEach((r, i) => r.status === 'fulfilled' && map.set(unique[i], r.value));
  return map;
}

function orderView(o: Order, products: Map<string, Product>) {
  return {
    orderId: o.id,
    shortId: `#${o.id.slice(0, 8)}`,
    placedAt: o.created_at.slice(0, 10),
    status: o.status,
    statusLabel: STATUS_LABEL[o.status] ?? o.status,
    explanation: STATUS_EXPLANATION[o.status],
    total: money(o.total_cents),
    items: o.items.map((it) => ({
      productId: it.product_id,
      name: listingText(products.get(it.product_id)?.name, 120) ?? 'Item no longer listed',
      quantity: it.quantity,
      price: money(it.price_cents),
    })),
  };
}

/** One sentence of facts computed in code; small models copy it instead of miscounting. */
export function ordersSummary(orders: Order[]): string {
  if (orders.length === 0) return 'The user has no orders.';
  const counts = new Map<string, number>();
  for (const o of orders) counts.set(o.status, (counts.get(o.status) ?? 0) + 1);
  const parts = [...counts].map(([status, n]) => `${n} ${(STATUS_LABEL[status] ?? status).toLowerCase()}`);
  const latest = orders[0];
  return `${orders.length} order(s): ${parts.join(', ')}. Latest: #${latest.id.slice(0, 8)} placed ${latest.created_at.slice(0, 10)}, ${(STATUS_LABEL[latest.status] ?? latest.status).toLowerCase()}, ${money(latest.total_cents)}.`;
}

const notFound = (err: unknown, message: string) => {
  // 403 (someone else's order) is reported as not found so ids can't be probed.
  if (err instanceof ServiceError && (err.status === 404 || err.status === 403 || err.status === 400)) throw new ToolInputError(message);
  throw err;
};

// ---------- tools ----------

export interface MarketplaceToolDeps {
  client: MarketplaceClient;
  handoff: HandoffService;
  categories?: CategoryCatalog;
  /** Failure reason from the saga read model (order-service doesn't store it). */
  orderFailureReason?: (orderId: string) => Promise<string | null>;
  /** Semantic product index (Phase 6); fused with keyword search when available. */
  semantic?: ProductSemanticSearch;
  /** Category tree cache TTL. */
  categoryTtlMs?: number;
}

export function createMarketplaceTools({ client, handoff, categories: categoriesCatalog, semantic, orderFailureReason, categoryTtlMs = 5 * 60_000 }: MarketplaceToolDeps): AgentTool[] {
  const catalog = categoriesCatalog ?? new CategoryCatalog(client, categoryTtlMs);

  async function findOrder(ref: string, ctx: ToolContext): Promise<Order> {
    const id = ref.trim().replace(/^#/, '').toLowerCase();
    let order: Order;
    if (UUID.test(id)) {
      order = await client.getOrder(id, ctx).catch((e) => notFound(e, 'Order not found.'));
    } else {
      const matches = (await client.listOrders(ctx)).filter((o) => o.id.toLowerCase().startsWith(id));
      if (matches.length === 0) throw new ToolInputError('Order not found.');
      if (matches.length > 1) throw new ToolInputError(`Several orders match: ${matches.map((o) => `#${o.id.slice(0, 8)}`).join(', ')}. Ask which one.`);
      order = matches[0];
    }
    // Defense in depth: never trust a downstream service alone with ownership.
    if (order.buyer_id !== ctx.userId) throw new ToolInputError('Order not found.');
    return order;
  }

  return [
    defineTool({
      name: 'search_products',
      description: 'Search second-hand listings available to buy. Use for "find/looking for/show me" requests. Prices are in EUR.',
      kind: 'read',
      schema: z.object({
        query: z.string().max(100).optional().describe('Keywords, e.g. "black leather jacket" or "nike air max"'),
        category: z.string().max(80).optional().describe('Category name, e.g. "Shoes" or "Women > Dresses"'),
        brand: z.string().max(60).optional(),
        color: z.string().max(30).optional().describe('Exact color, e.g. "black"'),
        size: z.string().max(20).optional().describe('Exact size, e.g. "M" or "42"'),
        material: z.string().max(30).optional().describe('e.g. "leather"'),
        gender: z.enum(GENDERS).optional(),
        condition: z.enum(CONDITIONS).optional(),
        minPrice: z.number().min(0).optional().describe('Minimum price in EUR'),
        maxPrice: z.number().min(0).optional().describe('Maximum price in EUR'),
        sort: z.enum(['newest', 'cheapest', 'most_expensive']).optional(),
        limit: z.number().int().min(1).max(10).optional(),
      }),
      async execute(a, ctx) {
        const limit = a.limit ?? 5;
        // Small models guess category names; an unknown one widens the search instead of failing it.
        const category = a.category ? await catalog.resolve(a.category, ctx.signal) : null;
        const categoryId = category?.id;
        const categoryNote = a.category && !category ? ` Category "${a.category}" does not exist, so all categories were searched.` : '';
        // The search service can't filter color/size/material, so scan a wider page and filter here.
        const attrs = { color: a.color, size: a.size, material: a.material };
        const postFilter = Object.values(attrs).some(Boolean);
        const minPriceCents = a.minPrice !== undefined ? Math.round(a.minPrice * 100) : undefined;
        const maxPriceCents = a.maxPrice !== undefined ? Math.round(a.maxPrice * 100) : undefined;
        // Semantic search adds meaning-based matches ("something warm for winter"); skipped when the user
        // asked for an explicit sort, which only the keyword index can honor across the whole catalogue.
        const useSemantic = Boolean(semantic && a.query && !a.sort);
        const semanticSearch = useSemantic
          ? semantic!
              .search(a.query!, { gender: a.gender, condition: a.condition, brand: a.brand, minPriceCents, maxPriceCents, categoryName: category?.name }, postFilter ? SCAN_LIMIT : limit * 3, ctx.signal)
              .catch((err: Error) => {
                ctx.log.warn({ errType: err.name }, 'semantic product search failed, using keyword results only');
                return [];
              })
          : Promise.resolve([]);
        const keywordSearch = client.searchProducts(
          {
            q: a.query,
            category: categoryId ?? undefined,
            brand: a.brand,
            gender: a.gender,
            condition: a.condition,
            minPriceCents,
            maxPriceCents,
            sort: a.sort,
            limit: postFilter ? SCAN_LIMIT : limit,
          },
          ctx,
        );
        const [res, semanticHits] = await Promise.all([keywordSearch, semanticSearch]);
        const byId = new Map<string, Product>();
        for (const h of semanticHits) byId.set(h.product.id, h.product);
        for (const p of res.products) byId.set(p.id, p); // keyword results carry the freshest data
        const candidates = useSemantic
          ? [...reciprocalRankFusion([res.products.map((p) => p.id), semanticHits.map((h) => h.product.id)]).keys()].map((id) => byId.get(id)!)
          : res.products;
        const semanticOnly = semanticHits.filter((h) => !res.products.some((p) => p.id === h.product.id)).length;
        const norm = (s: string) => s.trim().toLowerCase();
        const matches = postFilter
          ? candidates.filter((p) =>
              (Object.keys(attrs) as (keyof typeof attrs)[]).every((k) => !attrs[k] || norm(p[k]).includes(norm(attrs[k]!))),
            )
          : candidates;
        const shown = matches.slice(0, limit);
        const filters = Object.entries(attrs).filter(([, v]) => v).map(([k, v]) => `${k} "${v}"`).join(', ');
        const semanticNote = semanticOnly ? ` plus ${semanticOnly} similar listing(s) from semantic search` : '';
        const summary = postFilter
          ? `Scanned ${candidates.length} listing(s) (${res.total} keyword match(es)${semanticNote}); ${matches.length} also match ${filters}. Showing ${shown.length}.`
          : res.total || semanticOnly
            ? `${res.total} keyword match(es)${semanticNote}; showing the best ${shown.length}.`
            : 'No matching listings.';
        return {
          data: {
            summary: summary + categoryNote,
            total: postFilter ? matches.length : res.total + semanticOnly,
            showing: shown.length,
            products: shown.map((p) => productSummary(p)),
            ...(shown.length === 0 ? { hint: 'No matches. Say so honestly and suggest removing a filter or different keywords.' } : {}),
          },
          card: productsCard(shown),
        };
      },
    }),

    defineTool({
      name: 'get_product',
      description: 'Get full details of one listing (condition, size, material, description, availability).',
      kind: 'read',
      schema: z.object({ productId }),
      async execute(a, ctx) {
        const p = await client.getProduct(a.productId, ctx).catch((e) => notFound(e, 'Product not found.'));
        return { data: productSummary(p, true), card: productsCard([p]) };
      },
    }),

    defineTool({
      name: 'get_similar_products',
      description: 'Find listings similar to a given product (same category and audience).',
      kind: 'read',
      schema: z.object({ productId, limit: z.number().int().min(1).max(10).optional() }),
      async execute(a, ctx) {
        const p = await client.getProduct(a.productId, ctx).catch((e) => notFound(e, 'Product not found.'));
        const limit = a.limit ?? 5;
        const res = await client.searchProducts({ category: p.category_id ?? undefined, gender: p.gender || undefined, limit: limit + 1 }, ctx);
        const similar = res.products.filter((x) => x.id !== p.id).slice(0, limit);
        return { data: { basedOn: p.name, products: similar.map((x) => productSummary(x)) }, card: productsCard(similar) };
      },
    }),

    defineTool({
      name: 'get_categories',
      description: 'List the marketplace category tree (use names from here for search_products.category).',
      kind: 'read',
      schema: z.object({}),
      async execute(_a, ctx) {
        return { data: { categories: (await catalog.entries(ctx.signal)).map((c) => c.path) } };
      },
    }),

    defineTool({
      name: 'get_platform_settings',
      description: 'Public marketplace limits, e.g. the maximum number of photos per listing.',
      kind: 'read',
      schema: z.object({}),
      async execute(_a, ctx) {
        const s = await client.publicSettings(ctx);
        return { data: { maxPhotosPerListing: s.max_images_per_product, max_images_per_product: s.max_images_per_product } };
      },
    }),

    defineTool({
      name: 'list_my_orders',
      description: "List the signed-in user's own orders, newest first, with status and items.",
      kind: 'read',
      schema: z.object({ status: z.enum(ORDER_STATUSES).optional(), limit: z.number().int().min(1).max(10).optional() }),
      async execute(a, ctx) {
        const orders = (await client.listOrders(ctx))
          .filter((o) => o.buyer_id === ctx.userId && (!a.status || o.status === a.status))
          .sort((x, y) => y.created_at.localeCompare(x.created_at))
          .slice(0, a.limit ?? 5);
        const products = await productNames(client, orders.flatMap((o) => o.items.map((i) => i.product_id)), ctx.signal);
        return { data: { summary: ordersSummary(orders), count: orders.length, orders: orders.map((o) => orderView(o, products)) } };
      },
    }),

    defineTool({
      name: 'get_order',
      description: 'Get one of the user\'s orders with its status timeline and what the status means. Accepts the full id or the short "#xxxxxxxx" id.',
      kind: 'read',
      schema: z.object({ orderId: z.string().min(6).max(40).describe('Order id or short id like #a1b2c3d4') }),
      async execute(a, ctx) {
        const o = await findOrder(a.orderId, ctx);
        const failed = o.status === 'failed' || o.status === 'payment_failed';
        const [products, reason] = await Promise.all([
          productNames(client, o.items.map((i) => i.product_id), ctx.signal),
          failed && orderFailureReason ? orderFailureReason(o.id).catch(() => null) : null,
        ]);
        const view = { ...orderView(o, products), ...(reason ? { failureReason: sanitize(reason, 200) } : {}) };
        return {
          data: view,
          card: { type: 'order_timeline', data: { ...view, timeline: orderTimeline(o.status) } },
        };
      },
    }),

    defineTool({
      name: 'get_my_cart',
      description: "Show the signed-in user's shopping cart with item names, prices and total.",
      kind: 'read',
      schema: z.object({}),
      async execute(_a, ctx) {
        const cart = await client.getCart(ctx);
        const products = await productNames(client, cart.items.map((i) => i.product_id), ctx.signal);
        const items = cart.items.map((i) => {
          const p = products.get(i.product_id);
          return { productId: i.product_id, name: p?.name ?? 'Item no longer listed', quantity: i.quantity, price: money(i.price_cents), available: p ? isAvailable(p) : false };
        });
        const totalCents = cart.items.reduce((sum, i) => sum + i.price_cents * i.quantity, 0);
        return {
          data: {
            summary: items.length ? `The cart has ${items.length} item(s), total ${money(totalCents)}.` : 'The cart is empty.',
            itemCount: items.length,
            items,
            total: money(totalCents),
          },
          card: productsCard([...products.values()]),
        };
      },
    }),

    defineTool({
      name: 'list_my_favorites',
      description: "List the signed-in user's favorite (saved) listings.",
      kind: 'read',
      schema: z.object({ limit: z.number().int().min(1).max(20).optional() }),
      async execute(a, ctx) {
        const favorites = (await client.listFavorites(ctx)).slice(0, a.limit ?? 10);
        return {
          data: {
            summary: favorites.length ? `The user has ${favorites.length} favorite listing(s).` : 'The user has no favorites yet.',
            count: favorites.length,
            products: favorites.map((p) => productSummary(p)),
          },
          card: productsCard(favorites),
        };
      },
    }),

    defineTool({
      name: 'add_to_cart',
      description: "Propose adding a listing to the user's cart. The user must confirm in the app.",
      kind: 'write',
      schema: z.object({ productId, quantity: z.number().int().min(1).max(5).optional() }),
      async describe(a, ctx) {
        const p = await client.getProduct(a.productId, ctx).catch((e) => notFound(e, 'Product not found.'));
        if (!isAvailable(p)) throw new ToolInputError('This item is no longer available.');
        if (p.seller_id === ctx.userId) throw new ToolInputError("This is the user's own listing; it can't be added to their cart.");
        return `Add "${p.name}" (${money(p.price_cents)}) to your cart`;
      },
      async execute(a, ctx) {
        const cart = await client.addToCart(a.productId, a.quantity ?? 1, ctx).catch((e) => notFound(e, 'Product not found.'));
        return { data: { added: true, cartItemCount: cart.items.length } };
      },
    }),

    defineTool({
      name: 'toggle_favorite',
      description: 'Propose adding or removing a listing from the user\'s favorites. The user must confirm in the app.',
      kind: 'write',
      schema: z.object({ productId, action: z.enum(['add', 'remove']) }),
      async describe(a, ctx) {
        const [p, favorites] = await Promise.all([
          client.getProduct(a.productId, ctx).catch((e) => notFound(e, 'Product not found.')),
          client.listFavorites(ctx),
        ]);
        const saved = favorites.some((f) => f.id === p.id);
        if (a.action === 'add' && saved) throw new ToolInputError('This item is already in favorites.');
        if (a.action === 'remove' && !saved) throw new ToolInputError('This item is not in favorites.');
        return a.action === 'add' ? `Add "${p.name}" to your favorites` : `Remove "${p.name}" from your favorites`;
      },
      async execute(a, ctx) {
        if (a.action === 'add') await client.addFavorite(a.productId, ctx);
        else await client.removeFavorite(a.productId, ctx).catch((e) => notFound(e, 'This item is not in favorites.'));
        return { data: { [a.action === 'add' ? 'added' : 'removed']: true } };
      },
    }),

    defineTool({
      name: 'create_support_ticket',
      description: 'Propose sending a short summary of the problem to the human support team. The user must confirm in the app.',
      kind: 'write',
      schema: z.object({ summary: z.string().min(10).max(500).describe('One or two sentences describing the problem') }),
      async describe(a) {
        return `Send this to our support team: "${sanitize(a.summary, 200)}"`;
      },
      async execute(a, ctx) {
        const { ticketId } = await handoff.requestHandoff({
          userId: ctx.userId,
          conversationId: ctx.conversationId,
          reason: 'support_ticket',
          intent: null,
          language: 'en',
          transcript: [{ role: 'user', content: sanitize(a.summary, 500) }],
        });
        return { data: { ticketId } };
      },
    }),
  ];
}
