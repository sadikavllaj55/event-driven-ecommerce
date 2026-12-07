# Assistant Service

AI customer assistant backed by local LLMs via Ollama. Plan: [docs/todo.md](../../docs/todo.md) · Decisions: [docs/adr](../../docs/adr/README.md) · Scope/SLOs/persona: [docs/assistant](../../docs/assistant/README.md).

**Port:** 8086 · **Runtime:** Node ≥ 22.18 runs the TypeScript sources directly (type stripping, no build step).

## Run

```bash
# 1. Ollama + models (native macOS, Metal GPU)
scripts/ollama/setup-macos.sh            # install, tune, pull, build custom model, warm

# 2a. In Docker (talks to host Ollama via host.docker.internal)
docker compose up -d --build assistant-service

# 2b. Or locally with hot reload
cd services/assistant-service && cp .env.example .env && npm install && npm run dev
```

> `launchctl setenv` (used for the tuning in `ollama/ollama.env`) does not survive a reboot. Re-run `scripts/ollama/setup-macos.sh` after restarting; it's idempotent and skips installed models.

Linux/NVIDIA: `ASSISTANT_OLLAMA_URL=http://ollama:11434 docker compose --profile ai-gpu up -d` runs Ollama in a container, plus an `ollama-init` job that pulls the models and builds the custom model.

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Liveness: process is up (no dependency checks) |
| GET | `/ready` | Readiness: Ollama (+ required models), Postgres, Redis, RabbitMQ. 503 with per-check details if any is down or while shutting down |
| POST | `/assistant/actions/:id/confirm` | Executes a write action the agent proposed (confirmation card). Owner-only, single use, expires after 15 min. 200 executed / 404 expired or not yours / 502 downstream failure |
| GET | `/assistant/notifications?unread=true` | Proactive messages for the user (e.g. payment failed → offer help), with `suggestedPrompt` and an unread count |
| POST | `/assistant/notifications/:id/read` | Mark a notification as read (owner only) |
| POST | `/assistant/chat` | Streams an answer as SSE ([ADR 0004](../../docs/adr/0004-streaming-protocol.md)). Requires `X-User-ID` (set by the gateway). Body: `{ message, conversationId? }`; history is loaded server-side and the turn is persisted (the `meta` event returns `conversationId` and `messageId`) |
| GET | `/assistant/conversations` · `/assistant/conversations/:id` | Conversation list / messages (with citations, cards, feedback) |
| DELETE | `/assistant/conversations/:id` · `/assistant/conversations` | Delete one / all conversations |
| POST | `/assistant/messages/:id/feedback` | `{ rating: "up" \| "down", comment? }`; emits `assistant.feedback.submitted` |
| GET · PUT · DELETE | `/assistant/memory` · `/assistant/memory/settings` · `/assistant/memory/:key` | Opt-in long-term memory: view, enable/disable (disable deletes), forget one / all |

Try it directly (bypassing the gateway):

```bash
curl -N localhost:8086/assistant/chat -H 'content-type: application/json' \
  -H 'x-user-id: 7f9c2b1e-0000-4000-8000-000000000001' -d '{"message":"I want to buy something"}'
```

## Agent

A typed state graph ([ADR 0003](../../docs/adr/0003-agent-orchestration.md), see its amendment): `guard_in → classify → (refuse | handoff | clarify | rewrite → retrieve → generate ⇄ tools → verify)`.

- **Model router** ([src/llm/router.ts](./src/llm/router.ts)): `router` role (qwen3:1.7b) for classify/rewrite/clarify/verify, `agent` role (marketplace-assistant) for generation. Per-role first-token and total timeouts; falls back along the chain on timeout, overload or missing model (never after tokens were streamed); `think: false` only for thinking-capable models.
- **Routing is code, not model**: intent policy in [src/agent/policy.ts](./src/agent/policy.ts) (allowed tools per intent, required slots, grounding, refusal/handoff).
- **Tools** ([registry](./src/agent/tools/registry.ts), [marketplace tools](./src/agent/tools/marketplace.ts), [HTTP client](./src/clients/marketplace.ts)): zod-typed, user id injected from the request, invalid args/timeouts returned to the model, per-call timeouts abort the HTTP request.

  | Tool | Kind | Backend |
  |---|---|---|
  | `search_products` | read | product-service `/products/search` (+ in-code color/size/material filter) |
  | `get_product`, `get_similar_products` | read | product-service `/products/:id`, search |
  | `get_categories`, `get_platform_settings` | read | product-service `/categories`, `/settings/public` |
  | `list_my_orders`, `get_order` | read | order-service `/orders` (short `#xxxxxxxx` ids, saga timeline) |
  | `get_my_cart`, `list_my_favorites` | read | cart-service `/cart`, product-service `/favorites` |
  | `add_to_cart`, `toggle_favorite`, `create_support_ticket` | write (confirm) | cart-service, product-service, RabbitMQ handoff |

  Write tools validate first (e.g. availability, not your own listing), then store a pending action in Redis and emit a confirmation card. Nothing changes until the user confirms.
- **Guards**: heuristic input guard (injection, delimiter spoofing, length) and a streaming output filter (contact details redacted, UUIDs/dates preserved, prompt-leak block).

## Layout

```
src/
  index.ts        bootstrap, dependency wiring, graceful shutdown
  config.ts       zod-validated env (fails fast at boot)
  api/            Express app, middleware (request context, errors), routes
  agent/          graph engine, nodes, prompts, intent policy, tool registry
  llm/            model router (timeouts, fallback, streaming), Ollama client
  rag/            schema, Markdown chunker, embedder, hybrid retriever, rerankers, ingestion, eval
  guardrails/     input guard, streaming output filter, lexical grounding (Llama Guard in Phase 9)
  memory/         conversation store (Postgres + Redis), summarizer, opt-in user memory, token budgets
  events/         RabbitMQ connection, consumer (idempotency, retries, DLQ), outbox, handlers
  products/       product indexer (events + reconciliation), semantic product search
  clients/        marketplace HTTP client, category catalog
  infra/          Postgres/Redis clients, versioned migrations, timeouts
  resilience/     semaphore (admission/backpressure), circuit breaker, advisory locks
  cache/          semantic answer cache
  observability/  pino logger (redacted), OpenTelemetry tracing
ollama/           models.env, ollama.env (server tuning), Modelfile, models.lock
```

## Knowledge base (RAG)

Verified Markdown docs in [knowledge/](./knowledge) (see its README for the rules), stored in pgvector ([ADR 0002](../../docs/adr/0002-rag-vector-store.md)).

- **Ingestion** runs in the background at startup (`KB_INGEST_ON_START=true`) and with `npm run kb:ingest` (`-- --force` re-embeds everything, `-- --no-context` skips contextual prefixes). It's idempotent by checksum and prunes deleted docs.
- **Retrieval**: bge-m3 vector + Postgres full-text search, RRF fusion, language/audience filters, similarity gating; optional TEI cross-encoder (`RERANKER_URL`) or LLM reranker (`KB_RERANKER=llm`).
- **Quality**: `npm run kb:eval` prints hit@1/hit@5/MRR/latency over labeled questions; run it after editing docs or changing models/thresholds.

Outside Docker, set `DATABASE_URL=postgres://postgres:postgres@localhost:5433/ecommerce` for the CLI commands.

## Events (RabbitMQ)

See [ADR 0007](../../docs/adr/0007-event-driven-assistant.md). Queue `assistant.events` on the `orders` exchange:

- Consumes `product.*` (semantic product index), `order.created` / `stock.*` / `payment.*` (order read model + proactive notifications), `kb.document.updated` (re-ingest).
- Idempotent handlers (dedupe key committed with the effects), retry tiers 1 s / 10 s / 60 s, then `assistant.events.dlq`.
- Publishes `assistant.handoff.requested` through a transactional outbox (`assistant_outbox`).
- Product index reconciliation runs at startup and every `PRODUCT_INDEX_RECONCILE_MS` (default 6 h); set `PRODUCT_SEMANTIC_SEARCH=false` to use keyword search only.

## Performance & resilience

See [ADR 0008](../../docs/adr/0008-performance-and-scalability.md).

- **Semantic cache** (first-turn FAQ answers, before any LLM call; `SEMANTIC_CACHE`) and an **exact embedding cache** (Redis).
- **Admission control**: `CHAT_MAX_CONCURRENT` / `CHAT_MAX_QUEUE` / `CHAT_MAX_WAIT_MS` (defaults 4 / 8 / 45 s for one 16 GB node). A full line → `429` + `Retry-After`.
- **Ollama pool**: `OLLAMA_URLS=http://a:11434,http://b:11434` for least-loaded routing; `OLLAMA_PARALLEL_PER_HOST` sizes the per-role LLM limits.
- **Circuit breakers** per Ollama host and marketplace service; state in `GET /ready` → `resilience`.
- **Load test**: `k6 run scripts/k6/assistant.js` (env `BASE_URL`, `VUS`, `DURATION`).

## Configuration

All variables are validated in [src/config.ts](./src/config.ts). Required: `DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`. Model names come from [ollama/models.env](./ollama/models.env). Tracing turns on when `OTEL_EXPORTER_OTLP_ENDPOINT` is set.

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Watch mode with `.env` |
| `npm test` | Unit tests (`node --test`) |
| `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5433/ecommerce npm run test:integration` | Postgres integration tests (throwaway schema) |
| `npm run typecheck` | `tsc` (no emit) |
| `npm run kb:ingest` / `npm run kb:eval` | Ingest the knowledge base / evaluate retrieval |
| `node ../../scripts/bench-models.ts` | Benchmark the model portfolio (from repo root: `node scripts/bench-models.ts`) |
