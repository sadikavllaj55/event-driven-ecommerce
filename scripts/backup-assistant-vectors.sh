#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
backup_dir="${ASSISTANT_VECTOR_BACKUP_DIR:-${HOME}/.local/state/event-driven-ecommerce/assistant-vectors}"
umask 077
mkdir -p "$backup_dir"
backup_dir="$(cd "$backup_dir" && pwd)"

timestamp="$(date -u +'%Y%m%dT%H%M%SZ')"
backup_file="$backup_dir/assistant-vectors-$timestamp.dump"
tmp_file="$backup_file.tmp.$$"

if [[ -e "$backup_file" || -e "$tmp_file" ]]; then
  printf 'Backup path already exists: %s\n' "$backup_file" >&2
  exit 1
fi

cleanup() {
  rm -f "$tmp_file"
}
trap cleanup EXIT

cd "$repo_root"
docker compose exec -T postgres pg_dump \
  --username postgres \
  --dbname ecommerce \
  --format=custom \
  --data-only \
  --table=public.kb_documents \
  --table=public.kb_chunks \
  --table=public.product_embeddings \
  > "$tmp_file"

if [[ ! -s "$tmp_file" ]]; then
  printf 'pg_dump produced an empty archive\n' >&2
  exit 1
fi

docker compose exec -T postgres pg_restore --list < "$tmp_file" > /dev/null
mv "$tmp_file" "$backup_file"
printf 'Created and verified vector-store backup: %s\n' "$backup_file"
