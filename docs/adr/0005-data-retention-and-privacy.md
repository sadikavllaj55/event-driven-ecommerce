# ADR 0005: Conversation Data Retention and Privacy

- **Status:** Accepted
- **Date:** 2026-12-06

## Context

Conversations can contain personal data (names, addresses, phone numbers, order details). We store them for continuity, quality evaluation, and support handoff. The platform serves EU users, so GDPR applies (data minimization, purpose limitation, right to erasure and access).

## Decision

**Minimization before the model**
- Replace emails, phone numbers, IBANs, and card numbers with request-local reversible placeholders before any LLM call. The mapping stays in process memory, is never sent to a model or persisted, and placeholders are never restored into user-visible output.
- Tools return only fields necessary for the answer (no emails, phones, password hashes, or 2FA secrets, ever).

**Storage**
| Data | Location | Retention |
|---|---|---|
| Short-term context | Redis | 24 h TTL |
| Conversations & messages | Postgres `assistant_messages` (redacted text) | **90 days**, then hard delete |
| Tool-call audit | Postgres `assistant_tool_audit` (PII-redacted arguments) | Conversation retention; cascades on deletion |
| Feedback (👍/👎 + comment) | Postgres | 12 months, unlinked from user after 90 days |
| Support tickets / handoffs | Postgres | 24 months (customer-service obligation) |
| Traces (Langfuse/OTel) | Self-hosted | 30 days, PII-redacted payloads |
| Long-term memory (preferences) | Postgres | **Opt-in only**; until the user deletes it |
| Eval samples | Repo/eval store | Only anonymized, manually reviewed |

**User rights**
- `DELETE /assistant/conversations/:id` and `DELETE /assistant/conversations` (all), with cascading hard delete.
- "What the assistant remembers" view with per-fact delete.
- Account deletion (`user.deleted` event) → purge all assistant data asynchronously.
- Data export included in the user's data export.

**Security**
- Conversations are readable only by their owner and by admins via the support inbox (audited).
- Nightly retention job (cron) with metrics `assistant_retention_deleted_total`.

## Consequences

- ✅ GDPR-aligned; reduced blast radius if logs or traces leak.
- ⚠️ Redaction may slightly reduce answer quality (e.g., address questions), so these go to handoff.
- ⚠️ 90-day deletion limits long-term analytics; use aggregated metrics instead.

## Implementation status (2026-12-07)

Implemented in Phases 7 and 9: request-local PII tokenization before model calls and PII redaction at rest ([`guardrails/pii.ts`](../../services/assistant-service/src/guardrails/pii.ts)), local Llama Guard input/output moderation, prompt-injection checks, untrusted-data delimiters, per-user tool limits, and PII-redacted tool-call audit records. Redis short-term memory has a 24 h TTL; the daily purge deletes conversations after 90 days, unlinks feedback after 90 days and deletes it after 12 months. Users can delete one or all conversations and manage opt-in long-term memory. Feedback events publish message/conversation IDs and rating metadata, never the comment or user ID. Handoff events include user/conversation/ticket IDs and a transcript passed through the PII redactor; they omit the user's email address.

Still open: the `user.deleted` purge (user-service doesn't publish account deletion yet), and data export.
