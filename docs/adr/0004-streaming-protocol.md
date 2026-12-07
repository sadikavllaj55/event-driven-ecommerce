# ADR 0004: Streaming Protocol

- **Status:** Accepted
- **Date:** 2026-12-06

## Context

Answers take several seconds; users must see tokens immediately (TTFT < 1.5 s), plus structured events (tool progress, product cards, citations). Traffic goes browser → API Gateway (Express + `http-proxy-middleware`, JWT auth) → assistant service.

## Options

1. **Server-Sent Events (SSE)** over a `POST` response (`text/event-stream`): plain HTTP, works through the existing proxy and auth header, auto-chunked, one-directional.
2. **WebSocket**: bidirectional, but needs upgrade handling in the gateway, separate auth flow, sticky sessions, and its own rate limiting.
3. **Long polling**: simple but wasteful and laggy.

## Decision

Use **SSE over `POST /assistant/chat`**, consumed in the browser with `fetch` + `ReadableStream` (not `EventSource`, which can't send a body or `Authorization` header). Cancellation is done by `AbortController`, which closes the connection; the server aborts the Ollama request.

Event schema (versioned, validated by zod on both sides):

| Event | Payload |
|---|---|
| `meta` | `{ conversationId, messageId, promptVersion, schemaVersion: 1 }` |
| `status` | `{ message }`: progress text (e.g. a tool-call preamble), not part of the answer |
| `token` | `{ text }` |
| `tool_call` | `{ id, name, status: "started" \| "succeeded" \| "failed" }` |
| `card` | `{ card: { type, data } }`: `product` → `{ products: [{ id, name, brand, price, priceCents, imageUrl, condition, size, available, url }] }`; `order_timeline` → order view + `timeline: [{ step, label, state: done\|current\|failed\|skipped\|pending }]`; `confirmation` → `{ actionId, tool, label, expiresAt }` (confirm with `POST /assistant/actions/:actionId/confirm`) |
| `citation` | `{ index, title, url, snippet }`: only for sources the answer cites as `[n]` |
| `clarify` | `{ question, options: string[] }` |
| `handoff` | `{ ticketId, reason }` |
| `revise` | `{ reason }`: discard tokens streamed so far for this message; replacement tokens follow |
| `error` | `{ code, message, retryable }` |
| `done` | `{ finishReason, intent, models, usage: { promptTokens, completionTokens }, steps: [{ node, ms }], latencyMs }` |

`finishReason` is one of `answered`, `clarify`, `handoff`, `blocked`, `error`, `aborted`. The types live in [`src/agent/types.ts`](../../services/assistant-service/src/agent/types.ts) (`AgentEvent`).

Gateway requirements: no compression or buffering for `text/event-stream`, `X-Accel-Buffering: no`, proxy timeout ≥ 120 s, heartbeat comment `: ping` every 15 s.

## Consequences

- ✅ Reuses existing JWT auth, rate limiting, and proxy; no protocol upgrade.
- ✅ Typed events enable rich UI (cards, citations) beyond plain text.
- ⚠️ Server-push outside a request (proactive messages, human agent replies) needs a separate channel: poll `GET /assistant/conversations/:id` or add a dedicated `GET /assistant/events` SSE stream later.
