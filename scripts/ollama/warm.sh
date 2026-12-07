#!/usr/bin/env bash
# Loads the hot-path models into memory so the first user request has no cold-start penalty.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
wait_for_ollama
keep_alive="${OLLAMA_KEEP_ALIVE:-30m}"

agent="$ASSISTANT_MODEL_CUSTOM"
has_model "$agent" || agent="$ASSISTANT_MODEL_AGENT"

for model in "$agent" "$ASSISTANT_MODEL_ROUTER"; do
  start=$(date +%s)
  curl -fsS "$OLLAMA_URL/api/generate" -d "{\"model\":\"$model\",\"keep_alive\":\"$keep_alive\"}" >/dev/null
  log "🔥 $model loaded in $(( $(date +%s) - start ))s"
done

start=$(date +%s)
curl -fsS "$OLLAMA_URL/api/embed" -d "{\"model\":\"$ASSISTANT_MODEL_EMBED\",\"input\":\"warmup\",\"keep_alive\":\"$keep_alive\"}" >/dev/null
log "🔥 $ASSISTANT_MODEL_EMBED loaded in $(( $(date +%s) - start ))s"

curl -fsS "$OLLAMA_URL/api/ps" | grep -o '"name":"[^"]*"' | sed 's/"name":"\(.*\)"/   resident: \1/'
