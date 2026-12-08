# Assistant SLOs

Measured over a rolling 28-day window unless stated otherwise. Metrics are emitted by the assistant service (Prometheus) and Langfuse.

## Latency & availability

| SLI | Target | Measurement |
|---|---|---|
| Time to first token (TTFT) | p50 < 0.8 s, **p95 < 1.5 s** | `assistant_ttft_seconds` (request received → first `token` event) |
| Full answer latency | p50 < 4 s, **p95 < 8 s** | `assistant_response_seconds` (request → `done`) |
| Tool call latency | p95 < 1 s per call | `assistant_tool_duration_seconds{tool}` |
| Retrieval latency (hybrid + rerank) | p95 < 300 ms | `assistant_retrieval_seconds` |
| Availability | **99.5 %** of chat requests end with `done` (not `error`) | `assistant_requests_total{outcome}` |

## Quality

| SLI | Target | Measurement |
|---|---|---|
| Groundedness / faithfulness | **≥ 0.90** | LLM-as-judge on golden set (CI) and a 5 % production sample (weekly) |
| Answer relevancy | ≥ 0.85 | Same as above |
| Retrieval recall@5 | ≥ 0.90 | Golden set with labeled source chunks |
| Correct tool selection | ≥ 0.95 | Golden set with expected tool + args |
| Language match | ≥ 0.98 | Detector on answer vs user message |
| Unauthorized tool calls | **0** | Red-team suite + audit log |
| Escalation (handoff) rate | **< 15 %** | `assistant_handoffs_total / conversations` |
| Thumbs-up ratio | ≥ 80 % of rated answers | `assistant_feedback_total{rating}` |
| Containment (resolved without human) | ≥ 75 % | Conversations without handoff and no 👎 |

## Error budget policy

- Budget = 1 − target (e.g., 0.5 % failed requests per 28 days).
- **> 50 % burned:** freeze prompt and model changes; prioritize reliability work.
- **100 % burned:** roll back to the last good prompt/model version (feature flag), and run a post-incident review.

## Alerts

| Alert | Condition | Severity |
|---|---|---|
| Ollama down | `assistant_ollama_up == 0` for > 2 min | Page |
| TTFT burn | p95 TTFT > 1.5 s for 15 min | Page |
| Error spike | Error rate > 2 % for 10 min | Page |
| Queue saturation | `ollama_queue_depth` > 20 for 5 min | Ticket |
| Quality regression | Weekly faithfulness < 0.90 or 👎 rate > 25 % | Ticket |
| Moderation spike | Blocked inputs > 3× weekly baseline | Ticket |

## CI quality gate

PRs touching `prompts/`, `agent/`, `rag/`, or model config must pass the eval suite. They fail if any quality SLI target is missed or regresses by > 3 points versus `main`.
