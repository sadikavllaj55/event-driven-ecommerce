# TODO: Advanced AI Customer Assistant with Ollama

Goal: build a **production-grade, event-driven AI assistant** for the marketplace that answers customer questions, searches listings, tracks orders, explains policies, and hands off to humans. It runs fully on **local LLMs served by Ollama**: no data leaves the platform.

**Key capabilities**
- Agent with **tool calling** over live marketplace data (products, orders, cart, favorites)
- **Hybrid RAG** (Elasticsearch BM25 + pgvector + reranker) over FAQ and policy docs **and** product listings
- **Event-driven knowledge sync**: listings and orders stay fresh through RabbitMQ events
- **Streaming** answers over SSE, **multilingual** (EN/SQ/DE…), **multimodal** ("find items like this photo")
- **Guardrails**: PII redaction, prompt-injection defense, safety classifier, scoped authorization
- **Observability + evals**: OpenTelemetry traces, Langfuse, golden datasets, CI quality gates
- **Human handoff** to admin support inbox with full conversation context

---

## Target Architecture

```mermaid
flowchart TD
    UI[React SPA<br/>ChatWidget + SSE] -->|JWT| GW[API Gateway :8080<br/>auth · rate limit · SSE proxy]
    GW -->|/assistant| AS[Assistant Service<br/>TypeScript :8086]

    subgraph AI[AI Layer]
        AS --> ORCH[Agent Orchestrator<br/>state machine]
        ORCH --> GUARD[Guardrails<br/>PII · injection · Llama Guard]
        ORCH --> ROUTER[Model Router]
        ROUTER --> OLL[Ollama :11434<br/>chat · vision · embed]
        ORCH --> RET[Hybrid Retriever]
        RET --> PGV[(pgvector)]
        RET --> ES[(Elasticsearch BM25)]
        RET --> RR[Reranker]
        ORCH --> CACHE[(Redis<br/>semantic cache · sessions)]
    end

    ORCH -->|tools| Product[Product Service]
    ORCH -->|tools| Order[Order Service]
    ORCH -->|tools| Cart[Cart Service]
    ORCH -->|tools| User[User Service]

    RMQ{{RabbitMQ}} -->|product.* / order.* / kb.*| IDX[Indexer Worker]
    IDX --> OLL
    IDX --> PGV
    AS -->|assistant.handoff| RMQ
    RMQ --> Notification[Notification Service]

    AS --> OTEL[OpenTelemetry → Langfuse / Jaeger]
    AS --> PG[(PostgreSQL<br/>conversations · feedback)]
```

---

## Phase 0 — Design Decisions & ADRs

- [x] Write ADRs in `docs/adr/` for: model choice, RAG store (pgvector vs Elasticsearch dense vectors), orchestration approach, streaming protocol (SSE vs WebSocket), and data retention. See [adr/](./adr/README.md).
- [x] Define **scope**: which intents the bot handles (order status, returns, shipping, selling, product discovery, account/2FA help, verification badge), and which it must **refuse or escalate** (refunds, disputes, legal, account deletion). See [scope.md](./assistant/scope.md).
- [x] Define **SLOs**: first token < 1.5 s, full answer p95 < 8 s, groundedness ≥ 0.9, escalation rate < 15 %. See [slos.md](./assistant/slos.md).
- [x] Draft **persona & tone guide** (friendly, concise, marketplace-green brand voice, language mirrors the user). See [persona.md](./assistant/persona.md).

## Phase 1 — Ollama Runtime (Optimized)

- [x] Install natively on macOS for Metal GPU acceleration: `brew install ollama` and `brew services start ollama`. One command: [`scripts/ollama/setup-macos.sh`](../scripts/ollama/setup-macos.sh).
- [x] Pull a **model portfolio** (one per job). Configured in [models.env](../services/assistant-service/ollama/models.env), pulled with [`pull-models.sh`](../scripts/ollama/pull-models.sh) (vision/large models: `--optional`):
  | Role | Model | Why |
  |---|---|---|
  | Primary agent (tools) | `qwen3:8b` (16 GB dev) · `qwen3:14b` (≥ 32 GB) · fallback `llama3.1:8b` | Strong tool calling + reasoning |
  | Fast router / classifier | `qwen3:1.7b` / `llama3.2:3b` | Intent + query rewriting, low latency |
  | Embeddings | `bge-m3` (multilingual) or `nomic-embed-text` | Hybrid-friendly, supports Albanian/German |
  | Vision | `qwen2.5vl:7b` / `gemma3:12b` | Photo-based search, listing image Q&A |
  | Safety | `llama-guard3:1b` | Input/output moderation |
- [x] Create a custom **Modelfile** ([Modelfile](../services/assistant-service/ollama/Modelfile)) with pinned params: `num_ctx 8192` (16k on large machines, see [ADR 0006](./adr/0006-model-benchmarks-dev-hardware.md)), `temperature 0.2`, `top_p 0.9`, `repeat_penalty 1.1`, and a base system prompt. Build it with `ollama create marketplace-assistant -f Modelfile`.
- [x] Tune the server ([ollama.env](../services/assistant-service/ollama/ollama.env)): `OLLAMA_NUM_PARALLEL=2` (dev) / `4` (GPU), `OLLAMA_MAX_LOADED_MODELS=3`, `OLLAMA_KEEP_ALIVE=30m`, `OLLAMA_FLASH_ATTENTION=1`, `OLLAMA_KV_CACHE_TYPE=q8_0`.
- [x] Warm models on startup ([`warm.sh`](../scripts/ollama/warm.sh)) (empty `/api/generate` call with `keep_alive`) to avoid cold-start latency.
- [x] Benchmark tokens/sec and memory per model with a script ([`scripts/bench-models.ts`](../scripts/bench-models.ts)), then record the results in an ADR ([ADR 0006](./adr/0006-model-benchmarks-dev-hardware.md)).
- [x] Docker profile for Linux/GPU servers (`docker compose --profile ai-gpu up`): an `ollama` service with an `nvidia` device reservation, an `ollama-data` volume, and a healthcheck (`ollama list`).
- [x] An **init job** container (`ollama-init`) that runs `ollama pull` for all required models (idempotent).

## Phase 2 — Assistant Service Skeleton

- [x] `services/assistant-service/`: TypeScript and Express 5, matching [api-gateway](../services/api-gateway) conventions (`node --env-file`, ESM). Runs on port **8086** (8085 is taken locally). See [README](../services/assistant-service/README.md).
- [x] Libraries: `ollama` (official JS client), `zod` (schemas + structured outputs), `pg` + `pgvector`, `ioredis`, `amqplib`, `@opentelemetry/*`, `pino`.
- [x] Layered structure:
  ```
  src/
    api/          routes, SSE streaming, validation
    agent/        orchestrator, state machine, prompts, tools
    llm/          model router, Ollama client wrapper, retries, fallbacks
    rag/          chunking, embedding, hybrid retrieval, reranking
    guardrails/   PII, injection, moderation, output validators
    memory/       short-term (Redis), long-term summaries (Postgres)
    events/       RabbitMQ consumers/publishers
    observability/ tracing, metrics, logging
  ```
- [x] Config validated with zod at boot (fail fast).
- [x] `GET /health` (liveness) and `GET /ready` (Ollama + Postgres + Redis + RabbitMQ reachable).
- [x] Dockerfile (multi-stage, non-root user), then register it in [docker-compose.yml](../docker-compose.yml).

## Phase 3 — Agent Orchestration (State Machine)

- [x] Implement an explicit **graph / state machine** (hand-rolled or LangGraph.js):
  ```
  input → guard_in → classify_intent → rewrite_query
        → [retrieve_kb | call_tools | clarify | handoff]
        → generate → guard_out → verify_grounding → stream
  ```
- [x] **Intent classification** with the small model using **structured outputs** (`format: <JSON schema>`), with intents: `order_status`, `product_search`, `policy_question`, `selling_help`, `account_help`, `complaint`, `chitchat`, `out_of_scope`.
- [x] **Query rewriting**: resolve pronouns from history ("where is *it*?" → "status of order #123"), and translate to English for retrieval while answering in the user's language.
- [x] **Clarifying questions** when slots are missing (e.g., which order?), rendered as quick-reply chips.
- [x] **Tool-calling loop** with a max of 5 iterations, parallel tool execution where independent, and per-tool timeouts.
- [x] **Self-check step**: the model verifies the draft answer cites retrieved sources or tool results; regenerate once if not grounded.
- [x] **Model router**: small model for classify/rewrite, big model for generation, fallback to a smaller model on timeout or overload.
- [x] Implemented in [`src/agent/`](../services/assistant-service/src/agent) with deterministic refusals, a human-request cross-check, a no-data handoff, and inline output filtering. See the amendment in [ADR 0003](./adr/0003-agent-orchestration.md). `POST /assistant/chat` streams SSE.

## Phase 4 — Tools (Live Marketplace Data)

- [x] Define tools as zod schemas, then auto-convert them to Ollama `tools` JSON Schema.
- [x] Read tools:
  - `search_products({ query, category, brand, size, condition, priceMin, priceMax, sort })` → Product Service / Elasticsearch
  - `get_product({ productId })`, `get_similar_products({ productId })`; image uploads are described by the optional vision model and searched through `search_products({ query })`.
  - `list_my_orders({ status?, limit })`, `get_order({ orderId })` with **saga timeline** (stock reserved → payment → confirmed/compensated)
  - `get_my_cart()`, `list_my_favorites()`
  - `get_categories()`, `get_platform_settings()` (shipping fees, return window)
- [x] Write tools (**require explicit user confirmation** in the UI before executing):
  - `add_to_cart({ productId })`, `toggle_favorite({ productId })`, `create_support_ticket({ summary })`
- [x] **Authorization**: tools get the user id from the verified JWT (`X-User-Id`) and **never** from model arguments; ownership is checked server-side.
- [x] Render tool results to the UI as **structured cards** (product cards, order timeline), not only text.
- [x] Optional: expose the read-only marketplace tools as a stateless **MCP server** at `/assistant/mcp`, authenticated with per-user gateway JWTs; writes remain behind app confirmation. See [assistant-service README](../services/assistant-service/README.md#MCP-server).
- [x] Implemented in [`src/agent/tools/`](../services/assistant-service/src/agent/tools) and [`src/clients/marketplace.ts`](../services/assistant-service/src/clients/marketplace.ts). Write actions go through `POST /assistant/actions/:id/confirm`. Testing against the real models added: code-computed `summary` fields, order prefetch, in-code color/size/material filtering, an unknown-category fallback, and a fixed reply for proposals. See the Phase 4 notes in the [ADR 0003 amendment](./adr/0003-agent-orchestration.md).

## Phase 5 — Hybrid RAG Knowledge Base

- [x] Knowledge sources in [`services/assistant-service/knowledge/`](../services/assistant-service/knowledge) (Markdown with front-matter: `title`, `lang`, `audience`, `updated_at`, `url`, `source`): 7 docs covering buying, selling, account/2FA, profile/verified badge, search/favorites, terms/privacy and about. Every fact is traced to the app's pages, README or UI. **No shipping, returns, fees or payment-method policies exist in the app, so none were invented**: a "Topics not covered yet" section makes the assistant say so and point to support.
- [x] Enable **pgvector** (`pgvector/pgvector:pg16-trixie` image, which keeps the existing data volume's glibc collation) with tables:
  - `kb_documents (id, source, title, lang, version, checksum, updated_at)`
  - `kb_chunks (id, document_id, content, context_prefix, embedding vector(1024), tsv tsvector, metadata jsonb)`
  - HNSW index on `embedding`, GIN index on `tsv`
- [x] **Smart chunking**: heading-aware Markdown splitting (300–600 tokens, 15 % overlap).
- [x] **Contextual retrieval**: before embedding, prepend an LLM-generated 1–2 sentence context to each chunk (how it fits the document).
- [x] **Hybrid search**: vector (pgvector) and keyword (Postgres FTS or Elasticsearch BM25), merged with **Reciprocal Rank Fusion**.
- [x] **Reranking**: TEI cross-encoder client (`RERANKER_URL`) and LLM reranker (`KB_RERANKER=llm`) implemented and measured. Neither beat RRF + similarity gating on this hardware, so the default is none (see [ADR 0002 amendment](./adr/0002-rag-vector-store.md)).
- [x] **Metadata filtering**: language, audience (buyer/seller), freshness.
- [x] **Citations**: the answer includes `[1]`, `[2]` linked to source sections, shown as expandable sources in the UI.
- [x] Idempotent ingestion CLI that skips unchanged documents by checksum: `npm run kb:ingest`.
- [x] Admin page to upload, edit, and re-index knowledge docs. The Phase 12 management page imports Markdown files into the editor; saving validates and re-indexes the document.
- [x] Retrieval eval `npm run kb:eval`: hit@5 0.93, MRR 0.80, p50 33 ms. Two-stage grounding verification (lexical + LLM) removes false rejections of correct answers.

## Phase 6 — Event-Driven Indexing (RabbitMQ)

- [x] `Indexer Worker` consumes:
  - `product.created`, `product.updated`, `product.status_changed`, `product.deleted` → upsert or remove **product embeddings** for semantic product search. product-service now publishes the last three as thin events; `search_products` fuses keyword and semantic results.
  - `order.*`, `payment.*`, `stock.*` → keep an order-status read model for instant answers (includes the saga failure reason, shown by `get_order`)
  - `kb.document.updated` → re-chunk and re-embed (debounced, idempotent re-ingestion)
- [x] **Outbox / idempotency keys** to avoid duplicate processing; DLQ with retry and backoff (retry tiers 1 s / 10 s / 60 s → `assistant.events.dlq`).
- [x] Publish `assistant.handoff.requested` (via the outbox); Notification Service emails support and the user. `assistant.feedback.submitted` moves to Phase 7, which persists the messages it refers to.
- [x] Proactive messages (optional): on `payment.failed` / `stock.failed`, one notification per order with a suggested prompt (`GET /assistant/notifications`). Showing them in the chat inbox comes with Phases 7 and 11.
- [x] Design and measurements in [ADR 0007](./adr/0007-event-driven-assistant.md); Postgres integration tests via `npm run test:integration`.

## Phase 7 — Memory & Conversations

- [x] **Short-term memory**: last N turns in Redis (TTL 24 h), keyed by conversation. Postgres is the source of truth and the fallback when the cache expires. **The server owns history**: clients send only `conversationId`; client-supplied turns are rejected (they could fake assistant messages).
- [x] **Rolling summarization**: when context exceeds the token budget, summarize older turns with the small model (after the response; optimistic concurrency; newest ~60 % of the budget stays verbatim).
- [x] **Long-term memory (opt-in)**: user preferences (sizes, favorite brands) stored as structured facts, with a user-visible "what the assistant remembers" view and delete control (GDPR). Off by default; whitelisted keys only; extraction runs only when a message looks like a preference; turning it off deletes all facts.
- [x] Postgres tables: `assistant_conversations`, `assistant_messages (role, content, tool_calls jsonb, citations jsonb, model, latency_ms, tokens_in, tokens_out)`, `assistant_feedback`, plus memory tables. Content is PII-redacted at rest; feedback outlives messages and is unlinked from the user after 90 days.
- [x] **Token budgeting**: system prompt, memory, retrieved context, tools, and history, each with a hard limit ([budget.ts](../services/assistant-service/src/memory/budget.ts)). A test asserts the worst case fits the 8k context minus the answer reserve.
- [x] Feedback endpoint + `assistant.feedback.submitted` via the outbox (no comment text or user id published); daily retention purge (ADR 0005). Verification now treats the user's own words and saved preferences as sources and requires a concrete unsupported claim to reject.

## Phase 8 — Performance & Scalability

- [x] **SSE streaming** end-to-end; the gateway must disable buffering and compression for `text/event-stream`. The gateway now proxies `/assistant` (JWT, trusted `X-User-ID`, 180 s proxy timeout); verified tokens arrive incrementally.
- [x] **Semantic cache** in Redis: embed the question and return the cached answer if cosine similarity > 0.95 and it's a non-personal intent (policy/FAQ). Checked before any LLM call; only answers verified on the first attempt are cached; prompt/KB changes invalidate it. 0.95 was confirmed by measurement: near-miss questions score up to 0.88.
- [x] **Exact cache** for embeddings of repeated texts (Redis, shared by replicas).
- [x] **Request queue + concurrency limiter** in front of Ollama with backpressure returning `429 Retry-After`. Admission is acquired lazily (cache hits never queue), and per-role LLM limits apply.
- [x] Circuit breaker and timeouts around Ollama and downstream services (per host / per service; state shown in `/ready`).
- [x] Horizontal scaling: stateless assistant-service replicas, with multiple Ollama nodes behind a least-loaded router (`OLLAMA_URLS`). Background jobs are single-flight via advisory locks; verified with a second replica.
- [x] Load tests with **k6** (`scripts/k6/assistant.js`): 50 concurrent chats, measure TTFT and p95. Final: cached TTFT p95 4 ms, 0 % real errors, excess load shed with 429 (see [ADR 0008](./adr/0008-performance-and-scalability.md)).

## Phase 9 — Guardrails, Security & Privacy

- [x] **Input guard**: length limit (2,000 chars), language detection, **Llama Guard 3** moderation, prompt-injection heuristics + classifier.
- [x] **PII redaction** before sending to the model (emails, phones, IBAN, card numbers) with reversible placeholders.
- [x] **Indirect injection defense**: tool results and RAG chunks are wrapped as untrusted data and never treated as instructions; strip markup from listing descriptions.
- [x] **Output guard**: moderation, no leaked system prompt, no other users' data, JSON-schema validation for structured replies.
- [x] **Least privilege**: no admin tools are exposed; write tools need UI confirmation; per-user tool rate limits.
- [x] Gateway: dedicated `/assistant` rate limit (20 requests/min per authenticated user) and abuse detection.
- [x] Data retention policy (90 days), "delete my chat history" endpoint, and audit log of tool calls.
- [x] Red-team test suite (jailbreaks, injection via product descriptions, cross-user order lookup attempts).

## Phase 10 — API Gateway Integration

- [x] Add `ASSISTANT_SERVICE_URL` (`http://assistant-service:8086`) to [index.ts](../services/api-gateway/src/index.ts) and Docker Compose.
- [x] Routes: authenticated `/assistant` proxy injects the verified user ID, applies the per-user rate limit, and preserves SSE streaming.
- [x] Optional **guest mode** deferred; assistant routes remain authenticated.
- [x] API contract ([OpenAPI](../services/assistant-service/openapi.yaml)) for implemented routes:
  - `POST /assistant/chat` (SSE events: `meta`, `status`, `token`, `tool_call`, `card`, `citation`, `clarify`, `handoff`, `revise`, `error`, `done`; tool outcomes use `tool_call` status, not a `tool_result` event)
  - `GET /assistant/conversations`, `GET/DELETE /assistant/conversations/:id`
  - `POST /assistant/messages/:id/feedback`
  - `POST /assistant/actions/:id/confirm`, memory, and notification routes
- [x] Future API endpoints deferred until their implementation phases: `POST /assistant/handoff` (Phase 12) and `POST /assistant/image-search` (Phase 11).

## Phase 11 — Frontend Experience

- [x] `frontend/src/api/assistant.ts`: typed SSE client (`fetch` + `ReadableStream` + `AbortController`), zod-validated events in `schemas.ts`.
- [x] `ChatWidget` (floating launcher) and a full-page `/assistant` route with conversation history sidebar.
- [x] Live streaming with safe Markdown rendering, status indicator, stop-generation button, and regenerate.
- [x] Rich cards: product suggestions (add-to-cart / favorite), order saga timeline, and citations.
- [x] **Confirmation dialogs** for write actions proposed by the agent.
- [x] Quick replies and product-context suggestions.
- [x] **Image upload** for "find similar items" uses the optional local vision model; image bytes are not stored. **Voice input** uses the browser's Web Speech API when available.
- [x] 👍/👎 feedback with optional comment; "Talk to a human" handoff request.
- [x] Accessibility: ARIA live region and keyboard-accessible controls; responsive mobile layout.
- [x] Dark mode with system preference, a persisted light/dark override, and a theme selector.
- [x] Localize frontend UI strings in English, Albanian, and German; persist the locale preference and format dates and currency for the selected language. Assistant responses already follow the user's language.

## Phase 12 — Human Handoff & Admin Console

- [x] Handoff when: the user asks, confidence remains low after one clarification, two consecutive tool calls fail, or the intent is a complaint, refund, or dispute.
- [x] `support_tickets` with a conversation transcript, AI summary, detected intent, and sentiment.
- [x] Admin page **Support Inbox**: list or claim tickets, reply (delivered into the user's chat), resolve.
- [x] Admin **Assistant Analytics**: volume, intents, resolution rate, handoff rate, CSAT, top unanswered questions (to drive new KB docs), latency, and token usage.
- [x] Admin **Prompt & KB management**: versioned system prompts, A/B test variants, and Markdown knowledge-document import, editing, validation, and re-indexing.

## Phase 13 — Observability

- [x] **OpenTelemetry** traces across gateway → assistant → Ollama → tools → DB (span per graph node, tool, and LLM call).
- [x] Self-hosted **Langfuse** in Docker Compose for LLM traces, prompt versions, costs/tokens, and user feedback linking.
- [x] Prometheus metrics: `assistant_ttft_seconds`, `assistant_tokens_total`, `assistant_tool_calls_total{tool,status}`, `assistant_handoffs_total`, `ollama_queue_depth`; Grafana dashboard.
- [x] Structured logs (pino) with `traceId` and `conversationId`, and PII-safe logging.
- [x] Alerts: Prometheus rules for Ollama down, p95 latency breach, error rate, queue saturation, negative feedback, and input moderation spikes.

## Phase 14 — Evaluation & Quality

- [x] **Golden dataset** (`services/assistant-service/evals/`): 50 multilingual scenarios × 3 languages (150 questions), five per intent/language pair, with expected facts, tools, dispositions, and refusals.
- [x] **Retrieval metrics**: recall@k, MRR, nDCG for the hybrid retriever; unanswerable-query abstention is reported separately.
- [x] **Answer metrics**: local larger-model judge reports faithfulness, answer relevancy, rank-aware context precision, tone, and language match from JSONL samples.
- [x] **Tool-use evals**: correct tool + arguments, no unauthorized calls; JSONL CLI scores traces against golden cases and per-intent policy.
- [x] **promptfoo** configs for prompt regression tests and local red-teaming, sharing the production system-prompt builder.
- [x] CI gate: evals run on PRs that touch prompts, models, or RAG; fail if metrics drop below thresholds.
- [x] Online evaluation: sample 1% of completed production answers, score locally, store metrics only, and review weekly in Admin Assistant Analytics.

## Phase 15 — Testing

- [x] Unit: orchestrator nodes, tool authorization, PII redactor, chunker, RRF fusion (mocked Ollama client).
- [x] Contract tests for the SSE event schema shared by frontend and backend.
- [x] Integration with **Testcontainers** (Postgres + pgvector, Redis, RabbitMQ, and a tiny Ollama model like `qwen3:0.6b`).
- [x] Frontend: Vitest + Testing Library for the ChatWidget (streaming, abort, error, confirmation).
- [x] E2E: Playwright in `frontend/e2e/`: log in → ask about an order → see the timeline card → hand off to a human.
- [x] Chaos tests: inject an Ollama stream disconnect; verify partial output is not combined with fallback output, the assistant emits a retryable error, and a fresh request succeeds.

## Phase 16 — Deployment & Operations

- [x] Compose profiles: `ai` (CPU Ollama, assistant, indexer, Langfuse) and `ai-gpu` (NVIDIA Ollama), so the core stack can run without AI.
- [x] Model versioning: verify pinned Ollama model IDs (digest prefixes) during normal pulls/startup, refresh only with `--update`, and record model/prompt versions on both user and assistant messages.
- [x] Blue/green prompt rollout: apply the saved weighted prompt split only while `assistant_prompt_rollout_enabled` is true in platform settings; default off and fail closed to baseline.
- [x] Backup of the vector store; re-embedding migration plan when the embedding model changes. See [assistant-vector-store.md](./assistant-vector-store.md) and [`backup-assistant-vectors.sh`](../scripts/backup-assistant-vectors.sh).
- [x] Runbook in [assistant-runbook.md](./assistant-runbook.md) (restart Ollama, re-index KB, rotate models, incident handling).

## Phase 17 — Documentation

- [x] Update [README.md](../README.md): Assistant Service in the services table and Mermaid diagram, setup steps, environment variables, and hardware guidance (16 GB baseline for the default 8B portfolio; ≥ 32 GB RAM or ≥ 24 GB GPU for 14B).
- [x] Update [architecture.md](./architecture.md) and [frontend-architecture.md](./frontend-architecture.md) with the agent graph, the RAG pipeline, the event flows, and the SSE protocol.
- [x] Document the event schemas for `assistant.*` routing keys. See [assistant-event-schemas.md](./assistant-event-schemas.md).

---

## Suggested Milestones

| Milestone | Phases | Outcome |
|---|---|---|
| **M1 – MVP** | 1, 2, 3 (basic), 10, 11 (basic) | Streaming FAQ chat through gateway |
| **M2 – Smart** | 4, 5, 7 | Tool calling + hybrid RAG + memory |
| **M3 – Event-driven** | 6, 8 | Fresh product/order knowledge, caching, scaling |
| **M4 – Safe** | 9, 12 | Guardrails, human handoff, admin inbox |
| **M5 – Production** | 13–17 | Observability, evals in CI, tests, docs |

---

### References

- Ollama API: https://github.com/ollama/ollama/blob/main/docs/api.md
- Ollama tool calling and structured outputs: https://ollama.com/blog/tool-support, https://ollama.com/blog/structured-outputs
- Ollama JS client: https://github.com/ollama/ollama-js
- pgvector: https://github.com/pgvector/pgvector
- Contextual retrieval: https://www.anthropic.com/news/contextual-retrieval
- LangGraph.js: https://langchain-ai.github.io/langgraphjs/
- Langfuse (self-hosted): https://langfuse.com/docs
- RAGAS: https://docs.ragas.io · promptfoo: https://promptfoo.dev
- Llama Guard 3: https://ollama.com/library/llama-guard3
