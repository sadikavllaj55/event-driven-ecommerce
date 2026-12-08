import { z } from 'zod';

export const roleSchema = z.enum(['buyer', 'seller', 'admin']);
export const orderStatusSchema = z.enum([
  'pending',
  'stock_reserved',
  'paid',
  'failed',
  'payment_failed',
]);
export const conditionSchema = z.enum([
  'new_with_tags',
  'new_without_tags',
  'very_good',
  'good',
  'satisfactory',
]);
export const authClaimsSchema = z.object({
  sub: z.string().min(1),
  email: z.email(),
  role: roleSchema,
  exp: z.number().optional(),
});
export const loginResponseSchema = z.object({ token: z.string().min(1) });
export const productSchema = z.object({
  id: z.string().min(1),
  seller_id: z.string().min(1),
  name: z.string(),
  description: z.string(),
  price_cents: z.number().int().nonnegative(),
  original_price_cents: z.number().int().positive().nullable().optional(),
  price: z.string(),
  original_price: z.string().optional(),
  stock: z.number().int().nonnegative(),
  gender: z.string(),
  brand: z.string(),
  model_code: z.string(),
  condition: conditionSchema,
  material: z.string(),
  color: z.string(),
  size: z.string(),
  status: z.string(),
  image_url: z.string(),
  category_id: z.string().nullable(),
  images: z
    .array(
      z.object({
        id: z.string(),
        image_url: z.string(),
        position: z.number().int(),
      }),
    )
    .nullable()
    .transform((images) => images ?? []),
  created_at: z.iso.datetime({ offset: true }),
});
export const productSearchResultSchema = z
  .object({
    id: z.string().min(1),
    seller_id: z.string().min(1),
    name: z.string(),
    price_cents: z.number().int().nonnegative(),
    original_price_cents: z.number().int().positive().nullable().optional(),
    gender: z.string(),
    brand: z.string().optional(),
    size: z.string().optional(),
    condition: conditionSchema.optional(),
    image_url: z.string().optional(),
  })
  .transform((hit) => ({
    id: hit.id,
    name: hit.name,
    price: (hit.price_cents / 100).toFixed(2),
    original_price_cents: hit.original_price_cents ?? null,
    original_price:
      hit.original_price_cents == null
        ? undefined
        : (hit.original_price_cents / 100).toFixed(2),
    brand: hit.brand ?? '',
    size: hit.size ?? '',
    condition: hit.condition,
    image_url: hit.image_url ?? '',
    images: [],
  }));
export const pagedProductSearchSchema = z.object({
  products: productSearchResultSchema.array(),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  limit: z.number().int().positive(),
});
export const pagedProductsSchema = z.object({
  products: productSchema
    .array()
    .nullable()
    .transform((products) => products ?? []),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  limit: z.number().int().positive(),
});
export const profileSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  username: z.string().optional(),
  profile_verified: z.boolean().optional(),
  avatar_url: z.string(),
  bio: z.string(),
  created_at: z.iso.datetime({ offset: true }),
});
export const accountProfileSchema = profileSchema.extend({
  email: z.string().email(),
  username: z.string(),
  phone: z.string(),
  location: z.string(),
});
export const cartSchema = z.object({
  buyer_id: z.string(),
  items: z
    .array(
      z.object({
        product_id: z.string().min(1),
        quantity: z.number().int().positive(),
        price_cents: z.number().int().nonnegative(),
      }),
    )
    .nullable()
    .transform((items) => items ?? []),
});
export const orderSchema = z.object({
  id: z.string().min(1),
  buyer_id: z.string().min(1),
  status: orderStatusSchema,
  total_cents: z.number().int().nonnegative(),
  items: z.array(
    z.object({
      product_id: z.string().min(1),
      quantity: z.number().int().positive(),
      price_cents: z.number().int().nonnegative(),
      status: z.string().optional(),
    }),
  ),
  created_at: z.iso.datetime({ offset: true }),
});

export const assistantIntentSchema = z.enum([
  'order_status',
  'product_search',
  'product_question',
  'cart_favorites',
  'policy_question',
  'selling_help',
  'account_help',
  'complaint',
  'chitchat',
  'out_of_scope',
]);
export const assistantImageSearchResponseSchema = z.object({
  description: z.string().trim().min(1).max(800),
});
export const assistantFinishReasonSchema = z.enum([
  'answered',
  'clarify',
  'handoff',
  'blocked',
  'error',
  'aborted',
]);
export const assistantCardSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('product'),
    data: z.object({
      products: z.array(
        z.object({
          id: z.string().min(1),
          name: z.string().optional(),
          brand: z.string().optional(),
          price: z.string().optional(),
          priceCents: z.number().optional(),
          imageUrl: z.string().nullable().optional(),
          condition: z.string().optional(),
          size: z.string().nullable().optional(),
          available: z.boolean().optional(),
          url: z.string().optional(),
        }).passthrough(),
      ),
    }).passthrough(),
  }),
  z.object({
    type: z.literal('order_timeline'),
    data: z.object({
      timeline: z.array(
        z.object({
          step: z.string(),
          label: z.string(),
          state: z.enum(['done', 'current', 'failed', 'skipped', 'pending']),
        }),
      ),
    }).passthrough(),
  }),
  z.object({
    type: z.literal('confirmation'),
    data: z.object({
      actionId: z.uuid(),
      tool: z.string(),
      label: z.string(),
      expiresAt: z.string(),
    }).passthrough(),
  }),
]);
export const assistantCitationSchema = z.object({
  index: z.number().int(),
  title: z.string(),
  url: z.string().optional(),
  snippet: z.string().optional(),
});

export const assistantStreamPayloadSchemas = {
  meta: z.object({
    conversationId: z.uuid(),
    messageId: z.uuid(),
    promptVersion: z.string(),
    schemaVersion: z.literal(1),
  }).strict(),
  status: z.object({ message: z.string() }).strict(),
  token: z.object({ text: z.string() }).strict(),
  tool_call: z.object({
    id: z.string(),
    name: z.string(),
    status: z.enum(['started', 'succeeded', 'failed']),
  }).strict(),
  card: z.object({ card: assistantCardSchema }).strict(),
  citation: assistantCitationSchema.extend({ snippet: z.string() }).strict(),
  clarify: z.object({
    question: z.string(),
    options: z.array(z.string()),
  }).strict(),
  handoff: z.object({ ticketId: z.string(), reason: z.string() }).strict(),
  revise: z.object({ reason: z.string() }).strict(),
  error: z.object({
    code: z.string(),
    message: z.string(),
    retryable: z.boolean(),
  }).strict(),
  done: z.object({
    finishReason: assistantFinishReasonSchema,
    intent: assistantIntentSchema.nullable(),
    models: z.array(z.string()),
    usage: z.object({
      promptTokens: z.number().int(),
      completionTokens: z.number().int(),
    }),
    steps: z.array(z.object({ node: z.string(), ms: z.number() })),
    latencyMs: z.number(),
    ttftMs: z.number().nullable(),
    cached: z.boolean(),
  }).strict(),
} as const;

export const assistantConversationSummarySchema = z.object({
  id: z.uuid(),
  title: z.string().nullable(),
  messageCount: z.number().int().nonnegative(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  lastMessage: z.string().nullable(),
});
export const assistantConversationListSchema = z.object({
  conversations: z.array(assistantConversationSummarySchema),
});
export const assistantConversationSchema = z.object({
  id: z.uuid(),
  title: z.string().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  messages: z.array(z.object({
    id: z.uuid(),
    role: z.enum(['user', 'assistant']),
    content: z.string(),
    intent: assistantIntentSchema.nullable(),
    finishReason: assistantFinishReasonSchema.nullable(),
    citations: z.array(z.unknown()),
    cards: z.array(z.unknown()),
    createdAt: z.iso.datetime({ offset: true }),
    feedback: z.enum(['up', 'down']).nullable(),
  })),
});
export const assistantActionResultSchema = z.object({
  ok: z.boolean(),
  status: z.enum(['executed', 'not_found', 'failed']),
  message: z.string(),
  data: z.unknown().optional(),
});
