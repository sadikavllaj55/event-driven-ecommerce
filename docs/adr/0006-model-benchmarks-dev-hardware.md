# ADR 0006: Model Benchmarks and Dev Hardware Profile

- **Status:** Accepted
- **Date:** 2026-12-06
- **Related:** [ADR 0001](./0001-llm-runtime-and-model-choice.md), [SLOs](../assistant/slos.md)

## Context

ADR 0001 picked a model portfolio. Phase 1 required measuring it on real hardware to choose defaults and validate the [SLOs](../assistant/slos.md). The reference dev machine is an **Apple M4, 16 GB unified memory**, running the full Docker Compose stack (Docker VM: 7.65 GB) and native Ollama 0.40.21 with `ollama.env` tuning (flash attention, `q8_0` KV cache, `NUM_PARALLEL=2`).

## Results

`node scripts/bench-models.ts --runs 3` (median of 3, warm runs, 160-token generations):

| Role | Model | Cold load (s) | TTFT (ms) | Prompt tok/s | Gen tok/s | Memory (GB) | GPU % | Notes |
|---|---|---|---|---|---|---|---|---|
| agent | `marketplace-assistant` (qwen3:8b, ctx 16k) | 8.0 | 69 | 4108 | 18.0 | 7.7 | 100 | |
| agent | `marketplace-assistant` (qwen3:8b, **ctx 8k**) | 4.4 | 68 | 3873 | 18.1 | **6.3** | 100 | chosen |
| agent | `qwen3:8b` (ctx 4k default) | 3.2 | 63 | 949 | 18.6 | 5.6 | 100 | |
| router | `qwen3:1.7b` | 1.3 | 21 | 3753 | 98.0 | 1.5 | 100 | |
| embed | `bge-m3` | 0.6 | — | — | — | 0.7 | 100 | 1024-d, batch 16: 332 ms (48 docs/s) |
| safety | `llama-guard3:1b` | 6.6 | 19 | 12941 | 133.2 | 1.3 | 100 | |

Observations:

1. **Generation speed is the bottleneck**: 18 tok/s means an 80-word answer (~110 tokens) takes ≈ 6 s. That fits the p95 < 8 s SLO only with the persona's length limit. TTFT is far below 1.5 s when warm.
2. **Context size drives memory**: 16k → 8k context saves 1.4 GB (KV cache × 2 parallel slots).
3. **Shared weights, one runner**: `marketplace-assistant` and `qwen3:8b` share the same weights blob. Ollama keeps one runner per blob, and loading one with different options reloads it (`runner options changed`). The service must use **only** the custom model for the agent role.
4. **Dev hot set does not fit**: Ollama limits loads to *free system memory* (6.0 GiB observed with Docker + IDE + browser), not the 10.2 GiB GPU budget. Agent (5.8 GB) + router (1.8 GB) exceeds it, so the router evicts the agent and each switch costs a 1–6 s reload.

## Decision

- **Agent:** `marketplace-assistant` built on `qwen3:8b` with **`num_ctx 8192`**. This is enough for the system prompt (~400 tokens), 5 reranked chunks (~2.5k), tool results, and summarized history (Phase 7 token budget). Use `qwen3:14b` + 16k only on machines with ≥ 32 GB or a ≥ 24 GB GPU.
- **Thinking disabled on the hot path** (`think: false`); enable it only for offline evals and judges.
- **Production SLOs apply to the GPU deployment** (`--profile ai-gpu`, `NUM_PARALLEL=4`), not to 16 GB laptops.
- **16 GB dev machines** pick one of these:
  1. Lower Docker Desktop memory (Settings → Resources) to ~5 GB and stop unrelated containers, which frees ~2.5 GB so agent + router + embed stay resident; or
  2. Accept model swapping in dev (slower first responses, functionally identical); or
  3. Set `ASSISTANT_MODEL_ROUTER` to the agent model in dev, so routing reuses the resident runner (~300 ms per classification instead of ~50 ms).
- Re-run the benchmark and append a row here whenever a model, quantization, or Ollama version changes.

## Consequences

- ✅ Measured, reproducible defaults (`scripts/bench-models.ts`); fully GPU-offloaded on Apple Silicon.
- ✅ 8k context keeps the agent at 6.3 GB, leaving headroom for embeddings.
- ⚠️ Dev latency is noisier than production because of eviction; latency SLO checks must run on production-like hardware.
- ⚠️ Answers must stay short (persona limit) to meet the full-answer SLO at ~18 tok/s; streaming hides most of the wait.
