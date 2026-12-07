# ADR 0008: Performance, Backpressure and Scaling

- **Status:** Accepted
- **Date:** 2026-12-07
- **Code:** [`src/resilience/`](../../services/assistant-service/src/resilience), [`src/cache/`](../../services/assistant-service/src/cache), [`src/llm/hostPool.ts`](../../services/assistant-service/src/llm/hostPool.ts), [`scripts/k6/assistant.js`](../../scripts/k6/assistant.js)

## Context

One 16 GB dev node completes ~6–12 uncached chats/min (ADR 0006). Without controls, load piles up in Ollama, every request slows down, and failures cascade. Goals: fast answers for repeated FAQs, fast and honest rejection beyond capacity, isolation from failing dependencies, and stateless replicas.

## Decision

| Concern | Mechanism |
|---|---|
| Streaming | SSE end to end; the gateway proxies `/assistant` with JWT auth, trusted `X-User-ID`, no buffering/compression, 180 s proxy timeout |
| Repeated FAQs | **Semantic cache** (Redis) checked **right after the input guard, before any LLM call**; only first-turn, unflagged messages; only answers to cacheable intents (`policy_question`, `account_help`) that were verified on the first attempt; namespace = prompt version + KB checksum (edits invalidate); threshold 0.95 |
| Repeated texts | Exact embedding cache (Redis, Float32, 7 days) behind an in-process LRU |
| Admission | Per-replica semaphore (`CHAT_MAX_CONCURRENT`/`QUEUE`/`WAIT_MS`, default 4/8/45 s), acquired lazily before the first LLM step, so cache hits never queue. A full line gets **429 + Retry-After** before the stream opens; a queued chat gets a `status` ("you're #N in line"); a wait timeout becomes a retryable `overloaded` event |
| LLM concurrency | Per-role limits sized to `OLLAMA_PARALLEL_PER_HOST × hosts`; queue time doesn't count toward model timeouts |
| Failing dependencies | Circuit breakers per Ollama host and per marketplace service (open → fail fast → half-open trial); client aborts and 4xx don't count |
| Several Ollama nodes | `OLLAMA_URLS`: least-loaded routing across healthy hosts |
| Replicas | State in Postgres/Redis; competing consumers + idempotent handlers; outbox `SKIP LOCKED`; background jobs (KB ingest, product reconcile, retention) single-flight via `pg_try_advisory_lock` |
| Observability | `/ready` includes `resilience`: circuit states, LLM queues, chat admission |

**Cache threshold (measured, bge-m3):** different questions score up to **0.877** ("sell" vs "buy an item"), while real paraphrases score **0.67–0.92**. No threshold separates them, so the cache serves only near-identical wording (≥ 0.95). Correctness beats hit rate.

## Measurements (Apple M4, 16 GB, 1 Ollama node; k6, 50 VUs × 90 s, 70 % FAQ mix)

| Run | Cached TTFT p95 | Real errors | Shed (429 / in-stream) | Notes |
|---|---|---|---|---|
| Initial (cache after classify, eager admission, queue 32 × 60 s) | 40.7 s | 41 % | 20 / – | cache hits waited behind uncached chats; long waits timed out |
| **Final** (cache first, lazy admission, queue 8 × 45 s) | **4 ms** | **0 %** | 114 / 10 | uncached throughput ~9/min (hardware-bound) |

- Through the gateway: first token at 7.2 s, tokens spread to 9.6 s (true streaming); no JWT → 401.
- Second replica: 2 competing consumers; startup reconciliation checked 10,009 products in 1.3 s with 0 re-embeddings; one saga event → one projection update and one notification.

## Quality incidents found while load testing

- **A cached hallucination.** "Returns are handled by the seller" passed the lexical check at 0.6 overlap and the 1.7B judge, then got cached. Fixes: lexical threshold 0.75 (with curly-apostrophe normalization), 8B judge for sentences the lexical check can't confirm (`AGENT_VERIFY_ROLE`), explicit no-inference rules in the generation and judge prompts, and cache admission only for answers verified on the first attempt.
- **Unaligned Redis buffers.** `Float32Array` views on pooled Buffers crashed repeat questions; vectors are now copied before decoding, and cache read errors degrade to misses.

## Consequences

- ✅ Cached FAQs meet the TTFT SLO by orders of magnitude; overload produces fast, explicit backpressure instead of timeouts.
- ✅ Replicas scale horizontally without coordination beyond Postgres/Redis.
- ⚠️ Admission is per replica (total capacity = replicas × limit); a Redis-based global limiter is a follow-up if replicas share few Ollama nodes.
- ⚠️ Uncached latency SLOs (TTFT 1.5 s, p95 8 s) are not met on this hardware; they target the GPU deployment.
- ⚠️ The semantic cache rarely hits paraphrases by design.
