# ADR 0001: LLM Runtime and Model Choice

- **Status:** Accepted (agent default and context size refined by [ADR 0006](./0006-model-benchmarks-dev-hardware.md))
- **Date:** 2026-12-06

## Context

The assistant must answer customer questions, call marketplace tools, retrieve knowledge, moderate content, and understand listing photos. Requirements:

- **Privacy:** customer and order data must not leave our infrastructure.
- **Cost:** no per-token billing; predictable infrastructure cost.
- **Capabilities:** reliable tool calling, structured (JSON-schema) output, multilingual (EN, SQ, DE at minimum), vision.
- **Latency:** first token < 1.5 s (see [SLOs](../assistant/slos.md)).
- **Dev experience:** must run on a developer MacBook (Apple Silicon, ≥ 16 GB RAM).

## Options

1. **Hosted APIs** (OpenAI, Anthropic, Gemini): best quality, but data leaves the platform, per-token cost, and a vendor dependency.
2. **vLLM / TGI**: highest throughput on NVIDIA GPUs, but no macOS/Metal support and heavier ops.
3. **llama.cpp server**: lightweight, but manual model management, one model per process.
4. **Ollama**: wraps llama.cpp, Metal + CUDA, multi-model management, native tool calling, structured outputs, embeddings, vision, and an official JS client.

## Decision

Use **Ollama** as the LLM runtime, behind an internal `LlmClient` interface in the assistant service so the backend can be swapped (e.g., vLLM in production GPU clusters) without touching the agent code.

Use a **model portfolio**, one model per job, routed by the Model Router:

| Role | Default | Fallback | Rationale |
|---|---|---|---|
| Agent / generation | `qwen3:14b` | `llama3.1:8b` | Best open tool-calling + multilingual at this size |
| Router (intent, rewrite) | `qwen3:1.7b` | `llama3.2:3b` | < 200 ms classification with structured outputs |
| Embeddings | `bge-m3` (1024-d) | `nomic-embed-text` (768-d) | Multilingual dense retrieval; covers Albanian |
| Vision | `qwen2.5vl:7b` | `gemma3:12b` | Photo-based similar-item search |
| Safety | `llama-guard3:1b` | — | Input/output moderation (MLCommons taxonomy) |

Models are pinned by **digest** in config; every stored message records `model` + `prompt_version`.

## Consequences

- ✅ Data stays on-prem; zero marginal token cost; works offline in dev.
- ✅ Swappable runtime via `LlmClient`; per-task models keep latency low.
- ⚠️ Quality is below frontier hosted models, so it's mitigated by RAG, tools, a self-check step, and evals ([Phase 14](../todo.md)).
- ⚠️ Memory: running agent + router + embeddings concurrently needs ~16 GB; production needs a GPU node (≥ 24 GB VRAM).
- ⚠️ Changing the embedding model requires full re-indexing (dimension change), handled by a versioned `kb_chunks.embedding_model` column.
