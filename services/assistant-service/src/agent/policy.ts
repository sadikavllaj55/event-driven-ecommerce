import type { Intent, SlotName, Slots } from './types.ts';
import type { ToolCall } from '../llm/router.ts';

export interface IntentPolicy {
  /** Retrieve knowledge-base context before answering. */
  retrieve: boolean;
  /** Least privilege: the only tools the agent may call for this intent. */
  tools: readonly string[];
  /** Knowledge-base audience filter (documents for `all` are always included). */
  audience?: 'buyer' | 'seller';
  /** Slots that must be known before answering; otherwise ask a clarifying question. */
  requiredSlots: readonly SlotName[];
  /** Answer must be supported by context/tool results (verify_grounding runs). */
  grounded: boolean;
  handoff?: boolean;
  refuse?: boolean;
  /** Answers don't depend on the user, so first-turn answers may be served from the semantic cache. */
  cacheable?: boolean;
  /**
   * Tool calls executed in code before generation. Small models sometimes answer without calling
   * the obvious tool (observed for non-English order questions), so the data is fetched up front.
   */
  prefetch?: (slots: Slots) => ToolCall[];
}

const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({ function: { name, arguments: args } });

/** Mirrors docs/assistant/scope.md. */
export const INTENT_POLICY: Record<Intent, IntentPolicy> = {
  order_status: {
    retrieve: false,
    tools: ['list_my_orders', 'get_order', 'create_support_ticket'],
    requiredSlots: [],
    grounded: true,
    prefetch: (s) => [s.orderId ? call('get_order', { orderId: s.orderId }) : call('list_my_orders', { limit: 5 })],
  },
  product_search: {
    retrieve: false,
    // Write tools are allowed here too ("find X and add the cheapest to my cart"); they always need confirmation.
    tools: ['search_products', 'get_product', 'get_similar_products', 'get_categories', 'add_to_cart', 'toggle_favorite'],
    requiredSlots: ['productQuery'],
    grounded: true,
  },
  product_question: { retrieve: false, tools: ['get_product', 'search_products', 'get_similar_products', 'add_to_cart', 'toggle_favorite'], requiredSlots: [], grounded: true },
  cart_favorites: {
    retrieve: false,
    tools: ['get_my_cart', 'list_my_favorites', 'search_products', 'get_product', 'add_to_cart', 'toggle_favorite'],
    requiredSlots: [],
    grounded: true,
  },
  // No tools: if the knowledge base has nothing relevant, the agent hands off instead of guessing.
  policy_question: { retrieve: true, tools: [], requiredSlots: [], grounded: true, cacheable: true },
  selling_help: { retrieve: true, audience: 'seller', tools: ['get_platform_settings', 'get_categories'], requiredSlots: [], grounded: true },
  account_help: { retrieve: true, tools: [], requiredSlots: [], grounded: true, cacheable: true },
  complaint: { retrieve: false, tools: [], requiredSlots: [], grounded: false, handoff: true },
  chitchat: { retrieve: false, tools: [], requiredSlots: [], grounded: false },
  out_of_scope: { retrieve: false, tools: [], requiredSlots: [], grounded: false, refuse: true },
};

/**
 * Small router models over-report `wantsHuman`. A handoff request is honored only if the model
 * flags it AND the message contains an explicit request for a person (en/sq/de).
 */
export const HUMAN_REQUEST =
  /\b(human|real person|a person|someone|agent|representative|operator|support team|customer (service|support)|live chat|njeri|nj[eë] person|agjent|operator|stafi|ekipi|mensch|mitarbeiter(in)?|berater(in)?|kundendienst|kundenservice|echte[nr]? person|support[- ]?team)\b/i;
