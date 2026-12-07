# Assistant knowledge base

Markdown documents the assistant retrieves from (Phase 5, [ADR 0002](../../../docs/adr/0002-rag-vector-store.md)).

Rules:
- **Only verified facts.** Every document lists its `source` (app pages, README, UI). Never add policies (shipping times, return windows, fees) that the business hasn't defined; the assistant hands off to a human when the knowledge base has no answer.
- Front-matter keys: `title`, `lang` (ISO 639-1), `audience` (`all` | `buyer` | `seller`), `updated_at` (YYYY-MM-DD), `url` (app page to cite), `source`.
- Use `##` sections: each section becomes one or more retrieval chunks, and its heading is part of the chunk.
- After editing, run `npm run kb:ingest` (also runs automatically at service start). Unchanged files are skipped.

This README is not ingested.
