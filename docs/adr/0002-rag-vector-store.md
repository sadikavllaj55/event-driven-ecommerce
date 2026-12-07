# ADR 0002: RAG Vector Store

- **Status:** Accepted
- **Date:** 2026-12-06

## Context

The assistant retrieves from two corpora:

1. **Knowledge base** (policies, FAQ, guides): small (~hundreds of chunks), changes rarely, multilingual.
2. **Product listings**: large, changes constantly (events: `product.created/updated/status_changed/deleted`), already indexed in Elasticsearch with typo-tolerant BM25 + filters.

Pure vector search misses exact terms (brand names, model codes like `CW2288-111`, sizes); pure keyword search misses paraphrases ("send it back" ≈ "return policy").

## Options

1. **pgvector in the existing PostgreSQL**: transactional, simple ops, HNSW index, SQL filters, and FTS via `tsvector`.
2. **Elasticsearch `dense_vector` (kNN)**: one engine for hybrid search, but the KB would live in a search cluster without transactions; licensing caveats for some features (RRF in basic license varies by version).
3. **Dedicated vector DB** (Qdrant, Weaviate, Milvus): powerful, but one more stateful system to operate.

## Decision

- **Knowledge base → PostgreSQL + pgvector** (`pgvector/pgvector:pg16` image). Hybrid = HNSW cosine search + Postgres FTS (`tsvector`), fused with **Reciprocal Rank Fusion (k = 60)** in the assistant service.
- **Products → Elasticsearch** stays the source for product search (BM25 + filters via the existing Product Service). Product **embeddings** are stored in pgvector (`product_embeddings`) by the indexer worker for semantic and image similarity; results are fused with ES results via RRF.
- **Reranking**: top-30 fused candidates → cross-encoder `bge-reranker-v2-m3` → top-5 into the prompt.
- **Contextual chunks**: every KB chunk is embedded with an LLM-generated context prefix.

## Consequences

- ✅ No new database; backups, migrations, and transactions reuse the existing Postgres.
- ✅ Product search keeps the existing, tested ES relevance; vectors add semantic recall.
- ⚠️ Fusion happens in application code (two queries per retrieval) and adds ~20–40 ms.
- ⚠️ Reranker needs a small sidecar (Python/TEI); if it's unavailable, retrieval degrades to RRF order.
- 🔁 Revisit if product embeddings exceed ~5 M rows or p95 retrieval > 150 ms; then consider Qdrant or ES kNN.

## Amendment: Phase 5 implementation and measurements (2026-12-06)

Implemented in [`services/assistant-service/src/rag/`](../../services/assistant-service/src/rag); content in [`knowledge/`](../../services/assistant-service/knowledge) (only facts traceable to the app's FAQ/Terms/Privacy/About pages, README and UI).

- **Postgres image**: `pgvector/pgvector:pg16-trixie`. It's the same Debian/glibc 2.41 as the previous `postgres:16` image; the bookworm-based `pg16` tag caused a collation-version mismatch on the existing data volume.
- **Schema**: `kb_documents` / `kb_chunks` with HNSW (`vector_cosine_ops`) and a generated, weighted `tsvector` (heading A, body B) with per-language `regconfig`; migrated idempotently at startup under an advisory lock.
- **Ingestion**: heading-aware chunks (≤ 600 tokens, 15 % overlap), contextual prefixes from the router model, bge-m3 embeddings; checksum = content + chunker version + embedding model, so unchanged docs are skipped and model changes re-embed everything. Runs at startup and via `npm run kb:ingest`.
- **Retrieval**: vector top-20 + full-text top-20 (OR of stemmed terms), RRF (k = 60), metadata filters (language incl. English fallback, audience, max age).

`npm run kb:eval` (28 labeled questions incl. unanswerable and Albanian/German ones; Apple M4):

| Ranking stage | hit@1 | hit@5 | MRR | p50 latency |
|---|---|---|---|---|
| **None: RRF + similarity gate (default)** | 0.68 | **0.93** | 0.80 | **33 ms** |
| LLM reranker, qwen3:1.7b | 0.23 | 0.38 | 0.31 | 2.3 s |
| LLM reranker, qwen3:8b | 0.81 | 0.85 | 0.83 | 10.4 s |
| TEI `bge-reranker-base` (amd64 emulated) | 0.68 | 0.71 | 0.70 | 1.7 s |

Decision: **no reranker by default**. Candidates are gated by cosine similarity ≥ 0.42 and within 0.2 of the best hit. Answerable questions score 0.46–0.81 and unrelated ones < 0.42; in-domain partial matches ("Can I pay with PayPal?") are left to generation + grounding verification. A TEI cross-encoder (`RERANKER_URL`, e.g. `bge-reranker-v2-m3` on x86/GPU hosts) and the LLM reranker (`KB_RERANKER=llm`) remain available but must be re-calibrated with `kb:eval` before enabling.

Unanswerable topics are handled with content, not thresholds: a "Topics not covered yet" section states that no policy is published for payment methods, shipping, returns, refunds or fees. The assistant then answers honestly with a citation instead of guessing or handing off.

**Grounding verification** became two-stage (see [ADR 0003](./0003-agent-orchestration.md)): English sentences are checked lexically (content-word overlap ≥ 0.6, every number must appear in the sources, non-factual sentences pass), and only unconfirmed sentences reach the 1.7B judge. This removed false rejections of correct answers (verification 7–10 ms instead of ~2.3 s).
