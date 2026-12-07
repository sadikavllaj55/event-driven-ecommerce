# ADR 0003: Agent Orchestration

- **Status:** Accepted
- **Date:** 2026-12-06

## Context

The assistant must classify intent, rewrite queries, retrieve, call tools (up to several rounds), ask clarifying questions, guard input/output, verify grounding, and hand off to humans, while streaming tokens and being traceable and testable step by step.

## Options

1. **Single prompt + free-form tool loop ("ReAct")**: simplest, but behavior is implicit, hard to test, and easy to derail with prompt injection.
2. **LangChain agents**: fast to start, but heavy abstraction, frequent breaking changes, and hard to debug.
3. **Explicit state machine / graph** (hand-rolled or **LangGraph.js**): each step is a typed node with deterministic transitions; the LLM decides only *within* nodes.

## Decision

Implement the agent as an **explicit, typed state graph**. Start hand-rolled (~300 LOC, zero dependencies); adopt LangGraph.js only if we need checkpointing or human-in-the-loop interrupts beyond our own handoff.

```
guard_in → classify_intent → rewrite_query
  ├─ policy_question / selling_help / account_help → retrieve_kb ─┐
  ├─ order_status / product_search                → tool_loop  ──┤
  ├─ missing slots                                → clarify ─────┤ (ends turn)
  ├─ complaint / out_of_scope / low confidence    → handoff ─────┤ (ends turn)
  └─ chitchat                                     → generate ────┤
                                         generate ◄──────────────┘
                                         → guard_out → verify_grounding (≤1 retry) → stream
```

Rules:

- `AgentState` is a zod-typed object (messages, intent, slots, retrieved chunks, tool results, citations, flags).
- Every node is a pure-ish async function `(state, deps) → Partial<AgentState>`, which makes it unit-testable with a mocked `LlmClient`.
- `tool_loop`: max **5** iterations, max **3** parallel tool calls, **8 s** per-tool timeout.
- Routing/classification uses **structured outputs** (JSON schema) from the router model, never free-text parsing.
- Each node is an OpenTelemetry span and a Langfuse observation.

## Consequences

- ✅ Predictable, debuggable, testable; injection cannot skip guard nodes.
- ✅ Per-node model routing (small vs large) reduces latency.
- ⚠️ New intents require code changes (a new edge/node), which is intentional.
- ⚠️ Hand-rolled engine needs its own tests for transitions and loop limits.

## Amendment: Phase 3 implementation (2026-12-06)

Testing against the real models (qwen3:1.7b router, qwen3:8b agent) refined the graph. Code: [`services/assistant-service/src/agent/`](../../services/assistant-service/src/agent).

```
guard_in → classify ─┬─ prompt_injection flag | out_of_scope      → refuse (template)        ─┐
                     ├─ wantsHuman (model AND phrase match) | complaint → handoff         ─┤
                     ├─ low confidence | missing/vague required slot → clarify          ─┤
                     ├─ grounded intent, no tools registered      → handoff (no_data)      ─┤
                     └─ needs data → [rewrite if history or non-English]                   │
                          → retrieve (empty and no tools → handoff no_data) ─┐             │
                          → generate ⇄ tools (≤ 5 iterations) ◄──────────────┘             │
                          → verify ── ungrounded → revise → generate (once) → handoff      │
                                                                                     end ◄─┘
```

Changes vs. the original decision:

- **guard_out runs inline** in the token stream (`StreamGate`: clause-level redaction + 160-char hold-back that turns tool-call preambles into `status` events), instead of after generation, so TTFT stays low. Grounding is verified after streaming; a failure emits `revise` (see [ADR 0004](./0004-streaming-protocol.md)).
- **Deterministic refusals**: the 8B model wrote an off-topic poem and paraphrased its system prompt despite instructions. Out-of-scope and injection-flagged messages now get localized templates (no generation).
- **Model output is cross-checked by code**: `wantsHuman` was true for 6 of 10 test messages, so a handoff requires the flag *and* an explicit human-request phrase (en/sq/de). Self-reported confidence was always ≈ 0.9; it only filters extreme cases.
- **No-data short-circuit**: grounded intents with no tools and no retrieved chunks hand off immediately (1–3 s) instead of generating, failing verification twice, and handing off (18–23 s).
- **Structured outputs** are validated with zod and retried once; rewrite and clarify degrade to the original message or a template; verification fails open (logged).

### Phase 4 additions (tools, 2026-12-06)

Running against live services showed that the 8B model needs facts computed by code:

- **Code-computed summaries**: list tools return a `summary` sentence (e.g. "4 order(s): 2 confirmed and paid, 1 cancelled: payment failed, …"). Without it, the model reported "2 paid orders" for a user with 4 orders, and the 1.7B judge accepted it.
- **Prefetch**: `IntentPolicy.prefetch` runs the obvious tool in code before generation (`order_status` → `get_order` if an id slot exists, else `list_my_orders`). The model skipped tools for an Albanian order question.
- **Saga explanations in code**: order status, timeline and "you were not charged" explanations come from a fixed mapping of saga states, not from the model.
- **Search post-filters**: color/size/material aren't supported by the search service, so the tool scans 50 results and filters in code, reporting how many actually match. An unknown category widens the search instead of returning an error the model wouldn't recover from.
- **Write actions**: tools create a Redis-backed pending action (15 min, single use, owner-bound) and a confirmation card. When a round consists only of proposals, the reply is a localized template built from the action labels (the model kept saying "has been added" before confirmation). `POST /assistant/actions/:id/confirm` executes the action.
- **Defense in depth**: responses are zod-validated with unknown fields stripped (no `buyer_id`/`seller_id` reach the model), listing text is sanitized and truncated as untrusted input, another user's order is reported as "not found", and per-call timeouts abort the underlying HTTP request.

### Phase 6–7 additions (2026-12-07)

- **Tool nudge**: if a data intent's first reply has no tool call and is still inside the hold-back window ("Let me search…"), it becomes a `status` event and the model is told once to call a tool. Observed with semantic product searches.
- **Server-side memory**: history comes from the conversation store, never from the client. A rolling summary and opt-in user preferences enter the prompt under hard token budgets.
- **Verification sources** include the user's own message and saved preferences ("Noted: you wear size M" was being rejected). A rejection requires at least one concrete unsupported claim; the 1.7B judge sometimes returned `grounded: false` with no claim, which caused needless handoffs.
