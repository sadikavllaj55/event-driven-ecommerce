# Assistant vector-store backups and embedding migrations

The assistant stores knowledge-base vectors in `kb_chunks` and product vectors
in `product_embeddings`, in the Compose `ecommerce` PostgreSQL database. The
backup script archives those tables and the `kb_documents` rows referenced by
the chunks. It does not back up the rest of the marketplace database, schema,
or PostgreSQL volume.

## Back up

Start the Compose PostgreSQL service, then run from the repository root:

```sh
./scripts/backup-assistant-vectors.sh
```

By default, the custom-format `pg_dump` archive is written with owner-only
permissions under
`~/.local/state/event-driven-ecommerce/assistant-vectors/`. Set
`ASSISTANT_VECTOR_BACKUP_DIR` to use another directory. The script validates
the archive with `pg_restore --list` before publishing the final file; a
failed or interrupted dump is removed. Keep backups off the repository and
apply the deployment's retention and off-host-copy policy. Schedule this
script with the host's backup scheduler if regular recovery points are
required.

The archive contains product documents and knowledge content; protect it like
application data. This table-level backup is not a replacement for full
PostgreSQL backups.

## Restore

Restore only into a clean target database whose assistant schema and pgvector
extension have already been created by the assistant-service migrations. Stop
the assistant service and indexer first so they cannot write during restore.
The three archived tables must be empty; do not run this against populated
tables without a separately reviewed replacement procedure.

```sh
docker compose exec -T postgres pg_restore \
  --username postgres \
  --dbname ecommerce \
  --data-only \
  --no-owner \
  < /path/to/assistant-vectors-YYYYMMDDTHHMMSSZ.dump
```

After restore, verify row counts and run knowledge retrieval and semantic
product-search checks before returning traffic.

## Re-embedding migration plan

The current embedding schema is fixed at 1024 dimensions, and both vector
tables store the model name. Knowledge ingestion replaces a document's chunks
in place; product reconciliation updates rows in place. Queries currently
assume all rows belong to the configured embedder. Changing the model directly
can therefore mix incompatible vector spaces during a backfill, and a model
with a different dimension cannot fit the current vector columns.

Do not switch `ASSISTANT_MODEL_EMBED` on a live deployment as the migration
procedure. For a model change:

1. Record the current model identity/digest, vector dimension, and row counts.
   Confirm the replacement model's actual output dimension and run the
   assistant-vector backup above.
2. Add versioned shadow vector storage and model/dimension metadata for both
   corpora. Use vector columns and HNSW indexes sized for the new model; keep
   the currently active tables available for reads and rollback.
3. Update writes to populate the new version while the old version continues
   serving. Backfill KB vectors from each document's canonical Markdown,
   including admin-managed documents. Backfill product vectors from the
   product service's current active catalog rather than relying on stale
   indexed documents.
4. Confirm the backfill is complete and consistent: expected document/product
   counts, one model identity and dimension per version, valid indexes, and no
   missed changes from concurrent document edits or product events. Run
   `npm run kb:eval` and semantic product-search regression checks against the
   new version.
5. Switch the active embedding version atomically only after every serving
   replica can read it. Keep the old version and its backup through the
   observation period; rollback by switching reads back to the old version.
   Remove old vectors only after the new version meets retrieval and latency
   targets.

If the new model changes dimensions, a new vector column/table and matching
index are required; do not alter the existing column in place during the
backfill.
