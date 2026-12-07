# ADR 0005: Conversation Data Retention and Privacy

- **Status:** Accepted
- **Date:** 2026-12-06

## Context

Conversations can contain personal data (names, addresses, phone numbers, order details). We store them for continuity, quality evaluation, and support handoff. The platform serves EU users, so GDPR applies (data minimization, purpose limitation, right to erasure and access).

## Decision

**Minimization before the model**
- Redact emails, phone numbers, IBANs, card numbers, and street addresses with reversible placeholders (`<EMAIL_1>`) before any LLM call; restore them only in the user-visible output when needed.
- Tools return only fields necessary for the answer (no emails, phones, password hashes, or 2FA secrets, ever).

**Storage**
| Data | Location | Retention |
|---|---|---|
| Short-term context | Redis | 24 h TTL |
| Conversations & messages | Postgres `assistant_messages` (redacted text) | **90 days**, then hard delete |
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

Implemented in Phase 7 ([`src/memory/`](../../services/assistant-service/src/memory)): PII redaction of stored messages and summaries ([`guardrails/pii.ts`](../../services/assistant-service/src/guardrails/pii.ts)), Redis short-term memory with 24 h TTL, daily retention purge (conversations 90 days; feedback unlinked after 90 days, deleted after 12 months), delete one/all conversations, and opt-in long-term memory with view/forget/disable (disabling deletes all facts). Events carry no PII (`assistant.feedback.submitted` publishes ids and the rating, never the comment or user id).

Still open: redaction **before** LLM calls (Phase 9), the `user.deleted` purge (user-service doesn't publish account deletion yet), and data export.
