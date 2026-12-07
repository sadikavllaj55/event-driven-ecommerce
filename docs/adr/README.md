# Architecture Decision Records

Decisions for the AI Customer Assistant (see [todo.md](../todo.md)). Format: [MADR](https://adr.github.io/madr/)-lite: Context, Options, Decision, Consequences.

| # | Title | Status |
|---|---|---|
| [0001](./0001-llm-runtime-and-model-choice.md) | LLM runtime and model choice | Accepted |
| [0002](./0002-rag-vector-store.md) | RAG vector store: pgvector + Elasticsearch BM25 | Accepted |
| [0003](./0003-agent-orchestration.md) | Agent orchestration as an explicit state machine | Accepted |
| [0004](./0004-streaming-protocol.md) | Streaming protocol: Server-Sent Events | Accepted |
| [0005](./0005-data-retention-and-privacy.md) | Conversation data retention and privacy | Accepted |
| [0006](./0006-model-benchmarks-dev-hardware.md) | Model benchmarks and dev hardware profile | Accepted |
| [0007](./0007-event-driven-assistant.md) | Event-driven assistant: consumers, outbox, read models | Accepted |
| [0008](./0008-performance-and-scalability.md) | Performance, backpressure and scaling | Accepted |

New ADRs: copy the structure, use the next number, never edit an accepted ADR's decision. Supersede it with a new one instead.
