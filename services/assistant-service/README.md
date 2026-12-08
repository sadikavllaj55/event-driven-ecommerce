# Assistant Service

AI customer assistant backed by local LLMs via Ollama. Plan: [docs/todo.md](../../docs/todo.md) · Decisions: [docs/adr](../../docs/adr/README.md) · Scope/SLOs/persona: [docs/assistant](../../docs/assistant/README.md).

**Port:** 8086 · **Runtime:** Node ≥ 22.18 runs the TypeScript sources directly (type stripping, no build step).

## Run

```bash
# 1. Ollama + models (native macOS, Metal GPU)
scripts/ollama/setup-macos.sh            # install, tune, pull, build custom model, warm

# 2. Portable CPU-based AI profile (run from the repository root)
cp .env.langfuse.example .env.langfuse  # fill every blank secret before starting
docker compose --env-file .env.langfuse --profile ai up -d --build

# 3. Or locally with hot reload
cd services/assistant-service && cp .env.example .env && npm install && npm run dev
```

> `launchctl setenv` (used for the tuning in `ollama/ollama.env`) does not survive a reboot. Re-run `scripts/ollama/setup-macos.sh` after restarting; it's idempotent and skips installed models.

The `ai` profile starts a CPU-capable Ollama container (`localhost:11435`), pulls the configured models, builds the custom model, ingests the knowledge base, and starts the assistant and Langfuse. For native Ollama with Docker, set `ASSISTANT_OLLAMA_URL=http://host.docker.internal:11434`.

Linux/NVIDIA: `ASSISTANT_OLLAMA_URL=http://ollama:11434 docker compose --profile ai-gpu up -d --build` starts the NVIDIA Ollama service, model initialization, assistant, and indexer.

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Liveness: process is up (no dependency checks) |
| GET | `/ready` | Readiness: Ollama (+ required models), Postgres, Redis, RabbitMQ. 503 with per-check details if any is down or while shutting down |
| GET | `/metrics` | Prometheus metrics for TTFT/response latency, request outcomes, token usage, tool calls, handoffs, feedback, moderation blocks, Ollama readiness, and queue depth |
| POST | `/assistant/actions/:id/confirm` | Executes a write action the agent proposed (confirmation card). Owner-only, single use, expires after 15 min. 200 executed / 404 expired or not yours / 502 downstream failure |
| GET | `/assistant/notifications?unread=true` | Proactive messages for the user (e.g. payment failed → offer help), with `suggestedPrompt` and an unread count |
| POST | `/assistant/notifications/:id/read` | Mark a notification as read (owner only) |
| POST | `/assistant/chat` | Streams an answer as SSE ([ADR 0004](../../docs/adr/0004-streaming-protocol.md)). Requires `X-User-ID` (set by the gateway). Body: `{ message, conversationId? }`; history is loaded server-side and the turn is persisted (the `meta` event returns `conversationId` and `messageId`) |
| GET | `/assistant/conversations` · `/assistant/conversations/:id` | Conversation list / messages (with citations, cards, feedback) |
| DELETE | `/assistant/conversations/:id` · `/assistant/conversations` | Delete one / all conversations |
| POST | `/assistant/messages/:id/feedback` | `{ rating: "up" \| "down", comment? }`; emits `assistant.feedback.submitted` |
| GET · PUT · DELETE | `/assistant/memory` · `/assistant/memory/settings` · `/assistant/memory/:key` | Opt-in long-term memory: view, enable/disable (disable deletes), forget one / all |
| GET · POST | `/admin/assistant-prompts` | List prompt versions and their outcomes; create immutable guidance variants |
| PUT | `/admin/assistant-prompts/traffic` | Set per-user prompt traffic weights (must total 100; empty allocation pauses experiments) |
| GET · GET · PUT | `/admin/knowledge-documents` · `/admin/knowledge-documents/:slug` | List documents, read Markdown, or save a validated version and re-index it |
| PATCH | `/admin/knowledge-documents/:slug/status` | Include or exclude a document from retrieval without deleting its history |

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

Ollama model IDs are pinned in `ollama/models.lock` and verified during normal pulls and startup.
To intentionally refresh the pins, run `scripts/ollama/setup-macos.sh --update` (or pass `--update`
to the pull and custom-model scripts); review and commit the resulting lockfile.

## Knowledge base (RAG)

Verified Markdown docs in [knowledge/](./knowledge) (see its README for the rules), stored in pgvector ([ADR 0002](../../docs/adr/0002-rag-vector-store.md)).

- **Ingestion** runs in the background at startup (`KB_INGEST_ON_START=true`) and with `npm run kb:ingest` (`-- --force` re-embeds file-managed docs, `-- --no-context` skips contextual prefixes). It's idempotent by checksum and prunes deleted file-managed docs; documents saved from the admin UI are database-managed and survive file re-ingestion.
- **Admin editing** validates the same Markdown front matter as repository docs and re-embeds changed content before publishing it. Disabling a document removes it from retrieval while preserving its source and version metadata.
- **Retrieval**: bge-m3 vector + Postgres full-text search, RRF fusion, language/audience filters, similarity gating; optional TEI cross-encoder (`RERANKER_URL`) or LLM reranker (`KB_RERANKER=llm`).
- **Quality**: `npm run kb:eval` prints recall@1/recall@5, MRR, nDCG@5, unanswerable-query abstention accuracy, and latency over labeled questions; run it after editing docs or changing models/thresholds.

### Golden assistant dataset

[`evals/golden.json`](./evals/golden.json) contains 50 scenarios with English, Albanian, and German variants (150 questions total), balanced across all ten intents. Each scenario labels expected tool calls and arguments, factual checks, disposition, and refusal type; `npm test` validates the schema and intent/language coverage.

For tool-use scoring, prepare JSONL rows with `caseId`, `language`, and `actualCalls` (`name` plus `arguments`), then run `npm run tools:eval -- --input evals/tool-traces.jsonl`. It checks expected call names/arguments against the golden case and rejects calls outside the intent's policy. It requires no model or database and outputs only scores and tool names.

```json
{"caseId":"product-search-01","language":"en","actualCalls":[{"name":"search_products","arguments":{"color":"black","material":"wool","size":"M","maxPrice":80,"query":"black wool coat"}}]}
```

For answer scoring, prepare JSONL rows with `id`, `question`, `answer`, `language`, `expectedFacts`, `expectedDisposition`, `expectedRefusal`, `contexts`, and `toolResults`, then run `npm run answers:eval -- --input evals/answer-samples.jsonl`. For example:

```json
{"id":"policy-001","question":"How do returns work?","answer":"Returns are not covered in the published information; I can connect you with support.","language":"en","expectedFacts":["Returns are not covered; offer support instead of guessing."],"expectedDisposition":"answer","expectedRefusal":null,"contexts":["The marketplace has not published information on returns."],"toolResults":[]}
```

The scorer reports faithfulness, answer relevancy, rank-aware context precision, tone, and language match. It uses `ASSISTANT_MODEL_AGENT_LARGE` (default `qwen3:14b`) with no fallback to the serving model; pull that optional model first and use hardware with at least 32 GB RAM or a 24 GB GPU. Inputs are PII-redacted and delimiter-escaped before the Ollama judge call; use the default local endpoint to keep evaluation data on-device. The JSON report contains scores and case IDs, not the source text.

Promptfoo configs in [`evals/promptfoo/`](./evals/promptfoo/) cover prompt regressions and red-team probes. They render the production `agentSystemPrompt` function, then run against local `qwen3:8b`; attack generation and grading also use local Ollama. Run `npm run prompts:eval` or `npm run prompts:redteam` with Node.js 22.22.0 or newer. Set `OLLAMA_BASE_URL` if Ollama is not at `http://localhost:11434`. The current direct-prompt baseline fails the injection case because the model restates system instructions; keep this failure visible rather than weakening the assertion. These tests do not exercise API orchestration, tools, or guardrail middleware.

The [assistant evaluation workflow](../../.github/workflows/assistant-evals.yml) runs on pull requests that touch assistant prompts, model configuration, or RAG, and can also be started manually. It provisions local Ollama and pgvector services, runs typecheck/tests and the retrieval evaluation (85% minimum case success), then gates Promptfoo at a 75% pass rate with at least four cases. The `prompts:gate` command parses the JSON report and fails the workflow when either requirement is unmet.

In production, online evaluation samples completed answers at `ONLINE_EVAL_SAMPLE_RATE` (default 1%; set to `0` to disable, maximum 10%) and scores them with the local `ASSISTANT_MODEL_AGENT_LARGE` judge. Pull that model before enabling evaluation. A durable queue reads the existing PII-redacted user/assistant turns and retries failed judgments; evaluation rows contain scores and non-content metadata/message IDs only, never transcript text. Weekly aggregates appear in Admin Assistant Analytics. The online report scores answer relevancy, tone, and language match; it does not claim factual grounding without retaining source evidence. Evaluation is disabled outside production.

Prompt variants are immutable, numbered records. Traffic is deterministically split by user ID, each response stores its selected prompt version, and variant cards show message, answer, handoff, and feedback counts. Admin guidance only tunes answer style and structure; core safety, privacy, grounding, and tool-use rules remain code-controlled.

Outside Docker, set `DATABASE_URL=postgres://postgres:postgres@localhost:5433/ecommerce` for the CLI commands.

## Events (RabbitMQ)

See [ADR 0007](../../docs/adr/0007-event-driven-assistant.md) and the
[Assistant event payload schemas](../../docs/assistant-event-schemas.md). Queue
`assistant.events` on the `orders` exchange:

- Consumes `product.*` (semantic product index), `order.created` / `stock.*` / `payment.*` (order read model + proactive notifications), `kb.document.updated` (re-ingest).
- Idempotent handlers (dedupe key committed with the effects), retry tiers 1 s / 10 s / 60 s, then `assistant.events.dlq`.
- Publishes `assistant.handoff.requested` through a transactional outbox (`assistant_outbox`).
- Product index reconciliation runs at startup and every `PRODUCT_INDEX_RECONCILE_MS` (default 6 h); set `PRODUCT_SEMANTIC_SEARCH=false` to use keyword search only.

## MCP server

The Assistant Service exposes a stateless Streamable HTTP MCP endpoint at
`http://localhost:8080/assistant/mcp` through the authenticated API Gateway.
Set a strong `JWT_SECRET` in the project-root `.env` file; Compose passes the
same value to the gateway and `MCP_JWT_SECRET`. The endpoint is disabled when
`MCP_JWT_SECRET` is unset. Authenticate MCP requests with a Bearer access token
from `POST /login`; tokens expire after one hour. The service verifies the JWT
signature itself and rejects a forwarded `X-User-ID` that does not match the
token subject. The service also validates the Host header against
`MCP_ALLOWED_HOSTS` (default: `assistant-service,localhost,127.0.0.1`) and
rejects Origin headers unless listed in `MCP_ALLOWED_ORIGINS`. If using a
browser-based client, allow its origin in both `MCP_ALLOWED_ORIGINS` and the
gateway's `FRONTEND_ORIGIN`. The gateway's assistant rate limit (20
requests/minute) also applies.

Outside Compose, set `MCP_JWT_SECRET` in the assistant-service environment to
the same value as the API Gateway's `JWT_SECRET`. The read-only tools are
`search_products`, `get_product`, `get_similar_products`, `get_categories`,
`get_platform_settings`, `list_my_orders`, `get_order`, `get_my_cart`, and
`list_my_favorites`; cart, favorites, and support-ticket mutations remain
behind the app's explicit confirmation flow. This endpoint uses the existing
JWT as a manually configured Bearer token and does not implement OAuth
discovery/refresh. MCP clients that require OAuth are not supported by this
initial integration.

## Performance & resilience

See [ADR 0008](../../docs/adr/0008-performance-and-scalability.md).

- **Semantic cache** (first-turn FAQ answers, before any LLM call; `SEMANTIC_CACHE`) and an **exact embedding cache** (Redis).
- **Admission control**: `CHAT_MAX_CONCURRENT` / `CHAT_MAX_QUEUE` / `CHAT_MAX_WAIT_MS` (defaults 4 / 8 / 45 s for one 16 GB node). A full line → `429` + `Retry-After`.
- **Ollama pool**: `OLLAMA_URLS=http://a:11434,http://b:11434` for least-loaded routing; `OLLAMA_PARALLEL_PER_HOST` sizes the per-role LLM limits.
- **Circuit breakers** per Ollama host and marketplace service; state in `GET /ready` → `resilience`.
- **Load test**: `k6 run scripts/k6/assistant.js` (env `BASE_URL`, `VUS`, `DURATION`).

## Configuration

All variables are validated in [src/config.ts](./src/config.ts). Required: `DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`. Model names come from [ollama/models.env](./ollama/models.env). Tracing turns on when `OTEL_EXPORTER_OTLP_ENDPOINT` is set to an OTLP/HTTP base URL (for example `http://localhost:4318`) for both the gateway and assistant service. HTTP/Express, PostgreSQL, and Undici spans are automatically instrumented; agent graph nodes, LLM calls, and tool executions have explicit spans. PostgreSQL reporting omits parameter values.

Prompt variants use weighted traffic allocation in Assistant Management and the `assistant_prompt_rollout_enabled` platform setting as a kill switch. The setting defaults to `false`; enable it from Admin → Settings after saving the desired traffic split. Disabling it sends every user to the baseline prompt. The assistant refreshes the setting within five seconds and fails closed to baseline if the settings service is unavailable.

### Langfuse (self-hosted)

The `ai` and optional `observability` Compose profiles run Langfuse v4 with isolated PostgreSQL, ClickHouse, MinIO, and Redis volumes. The UI binds to `127.0.0.1:3000` and MinIO to localhost only. This local Compose deployment is for development; use the [official Langfuse deployment guidance](https://langfuse.com/self-hosting/deployment/docker-compose) for production sizing, backups, and security.

1. Copy the root [.env.langfuse.example](../../.env.langfuse.example) to `.env.langfuse`. Fill every blank service secret with random values; generate `LANGFUSE_ENCRYPTION_KEY` as 32 random bytes (64 hex characters).
2. Start the optional services with `docker compose --env-file .env.langfuse --profile observability up -d`.
3. Open `http://localhost:3000`, create the first user and project, and copy the project's public and secret keys into `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY`.
4. Set `OTEL_EXPORTER_OTLP_ENDPOINT=http://langfuse-web:3000/api/public/otel` in `.env.langfuse`, then restart the app containers with `docker compose --env-file .env.langfuse --profile observability up -d --force-recreate api-gateway assistant-service`.

The exporter adds Langfuse's v4 real-time-ingestion header and authenticates with the project keys. Traces include the selected prompt variant, model names, and token counts; user prompts, answers, user IDs, and feedback comments are not sent as attributes. Assistant message trace IDs are persisted so feedback scores can be linked to the originating trace. Ollama token usage is captured, but Langfuse cannot infer local compute costs; configure model pricing in Langfuse if you want an estimate. To stop the profile without deleting its data, use the same `--env-file` and profile with `docker compose down` (do not add `-v` unless you intend to delete its volumes).

### Prometheus and Grafana

The same optional `observability` profile scrapes the assistant's `/metrics` endpoint and provisions an Assistant Metrics dashboard in Grafana. Start it with `docker compose --profile observability up -d prometheus grafana`, then open Prometheus at `http://localhost:9092` or Grafana at `http://localhost:3001` (default local credentials are `admin` / `admin`; set `GRAFANA_ADMIN_PASSWORD` to change the password). The dashboard plots p50/p95 time to first token, prompt/completion token rates, tool-call outcomes, handoff rate, and the current LLM queue depth.

Metrics are process-local counters and histograms, so they reset on assistant restarts and are not intended for per-user analytics. Tool labels are restricted to registered tools (unknown names are grouped as `other`) to keep metric cardinality bounded.

Prometheus loads alert rules for Ollama readiness, p95 TTFT/response latency, error rate, queue saturation, negative feedback, and input-moderation spikes. They follow the thresholds in [Assistant SLOs](../../docs/assistant/slos.md) and appear at `http://localhost:9092/alerts`. Moderation counts include Llama Guard `unsafe` verdicts, not fast input checks or prompt-leak filtering. Severity labels are set, but notification delivery is not configured; connect an Alertmanager receiver for paging or ticket creation. The weekly faithfulness alert remains deferred until online evaluation metrics are available.

### Structured logs

Assistant request logs are Pino JSON and include `requestId`, the active OpenTelemetry `traceId` (or `null` when tracing is disabled), and the validated `conversationId` for chat requests. User IDs and raw request payloads, messages, retrieval queries, tool arguments, and error messages are not logged; Pino redaction also masks sensitive fields as a fallback.

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Watch mode with `.env` |
| `npm test` | Unit tests (`node --test`) |
| `npm run test:integration` | Testcontainers integration tests (Postgres/pgvector, Redis, RabbitMQ, Ollama with `qwen3:0.6b`; Docker required) |
| `npm run typecheck` | `tsc` (no emit) |
| `npm run kb:ingest` / `npm run kb:eval` | Ingest the knowledge base / evaluate retrieval |
| `npm run answers:eval -- --input <samples.jsonl>` | Score supplied answer samples with the larger local judge model |
| `npm run tools:eval -- --input <traces.jsonl>` | Score tool calls against golden cases and per-intent authorization |
| `npm run prompts:eval` / `npm run prompts:redteam` | Run local prompt regressions / adversarial prompt scans with Promptfoo |
| `npm run prompts:gate -- --input <report.json>` | Enforce the Promptfoo CI pass-rate and minimum-sample thresholds |
| `node ../../scripts/bench-models.ts` | Benchmark the model portfolio (from repo root: `node scripts/bench-models.ts`) |
