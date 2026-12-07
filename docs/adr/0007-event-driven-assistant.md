# ADR 0007: Event-Driven Assistant (Consumers, Outbox, Read Models)

- **Status:** Accepted
- **Date:** 2026-12-07
- **Code:** [`services/assistant-service/src/events/`](../../services/assistant-service/src/events), [`src/products/`](../../services/assistant-service/src/products)

## Context

The assistant must stay current with the marketplace (listings change constantly; orders move through a saga), react to saga outcomes proactively, and publish its own events (handoffs) reliably, all over the existing `orders` topic exchange, under at-least-once delivery, possible reordering, and broker outages.

Findings from the code: product-service published only `product.created`; `stock.*` / `payment.*` results carry only `order_id` (no buyer); the internal user endpoint returns emails, so events don't need to carry PII.

## Decision

**1. Thin product events.** product-service now publishes `product.updated`, `product.status_changed`, `product.deleted` (`event_id`, `product_id`, `status`, `occurred_at`; AMQP `message_id = event_id`). Consumers fetch current state, so reordering and redelivery are harmless and payloads never go stale.

**2. One durable consumer queue** `assistant.events` with:

| Concern | Mechanism |
|---|---|
| Idempotency | Event key (`message_id`, else SHA-256 of key + body) inserted into `assistant_processed_events` **in the same transaction** as the handler's writes, so effects apply exactly once |
| Transient failures | Copy republished (with confirm) to `assistant.events.retry.{1000,10000,60000}`: TTL queues that dead-letter back into the main queue; `x-attempt` and `x-original-routing-key` headers |
| Poison messages | Invalid JSON or retries exhausted → `assistant.events.dlx` → `assistant.events.dlq` with `x-dead-letter-reason` |
| Reconnects | Topology and consumers are re-declared after every reconnect (`RabbitConnection.onConnect`) |

**3. Transactional outbox** (`assistant_outbox`) for published events (`assistant.handoff.requested`): rows are written with the business change; a relay publishes with broker confirms (`message_id` = row id), with exponential backoff up to 5 min. A handoff succeeds even while RabbitMQ is down.

**4. Read models.**
- `assistant_order_projection`, built from `order.created` + `stock.*` + `payment.*`. Status is applied by rank (pending < stock_reserved < terminal), so late or out-of-order events never regress it. It stores the saga failure reason (not kept by order-service), which `get_order` returns as `failureReason`.
- `product_embeddings`: a bge-m3 vector per active product plus filter columns, kept fresh by product events. Periodic reconciliation (default every 6 h, with retry/backoff) backfills, prunes after a complete pass only, and skips unchanged products by content hash.

**5. Proactive messages.** Terminal failures (`payment_failed`, `order_failed`) create one `assistant_notifications` row per (type, order) once the buyer is known, whichever event arrives last. Served by `GET /assistant/notifications` and `POST /assistant/notifications/:id/read`, with a suggested follow-up prompt.

**6. Hybrid product search.** `search_products` fuses Elasticsearch (keyword, filters, sort) and the semantic index (same filters in SQL) with RRF. An explicit sort uses keyword search only.

**7. Versioned migrations** (`assistant_schema_migrations`, advisory lock) replace ad-hoc schema setup.

## Measurements (Apple M4, dev stack)

- Backfill: 10,009 products embedded in 344 s (~29/s); later passes re-embed only changed products.
- Pause → reactivate a listing: index row removed and re-created within the polling interval (< 3 s).
- Real failed payment (order above the €100 limit): projection `payment_failed` with reason, one notification; ~4 s end to end.
- Handoff: outbox row published on the first attempt; notification-service sent the support email and the customer confirmation (email looked up at send time).
- Poison message on `product.updated`: dead-lettered with reason `invalid JSON`, no retry loop.
- "Something warm to wear this winter" returned coats via semantic search (no keyword overlap).

## Consequences

- ✅ Exactly-once effects on top of at-least-once delivery; durable publishing; replayable read models.
- ✅ No PII in events (ADR 0005); thin product events avoid schema coupling.
- ⚠️ Handlers that call Ollama (product embeddings) hold a DB transaction for ~100 ms; acceptable at current volume. Move to a separate worker if event rates grow.
- ⚠️ `assistant.feedback.submitted` needs persisted messages and is deferred to Phase 7.
- ⚠️ Retry delays use per-queue TTLs; changing them requires new queue names (queue arguments are immutable).
