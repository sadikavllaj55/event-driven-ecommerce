#!/usr/bin/env bash
# Idempotently pulls the assistant model portfolio and verifies models.lock (name -> digest).
# Usage: scripts/ollama/pull-models.sh [--optional] [--update]
#   --optional  also pull OLLAMA_OPTIONAL_MODELS (vision, fallback, large agent)
#   --update    explicitly fetch current tags and update models.lock
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

include_optional="${OLLAMA_PULL_OPTIONAL:-0}"
update=0
for arg in "$@"; do
  case "$arg" in
    --optional) include_optional=1 ;;
    --update) update=1 ;;
    *) warn "unknown argument: $arg"; exit 2 ;;
  esac
done

wait_for_ollama

models="$OLLAMA_REQUIRED_MODELS"
[[ "$include_optional" == "1" ]] && models="$models $OLLAMA_OPTIONAL_MODELS"

for model in $models; do
  expected="$(locked_model_id "$model")"
  installed="$(model_id "$model")"
  if [[ "$update" == "0" ]]; then
    if [[ -z "$expected" ]]; then
      warn "no pinned model ID for $(full_name "$model"); review the new version and run with --update"
      exit 1
    fi
    if [[ -n "$installed" ]]; then
      if [[ "$installed" != "$expected" ]]; then
        warn "model ID changed for $(full_name "$model"): expected $expected, found $installed; review and run with --update"
        exit 1
      fi
      log "✓ $model matches pinned ID $expected"
      continue
    fi
  fi
  log "↓ pulling $model"
  ollama pull "$model"
  installed="$(model_id "$model")"
  [[ -n "$installed" ]] || { warn "failed to pull $model"; exit 1; }
  if [[ "$update" == "0" && "$installed" != "$expected" ]]; then
    warn "pulled model ID does not match the pin for $(full_name "$model"): expected $expected, found $installed"
    exit 1
  fi
done

if [[ "$update" == "1" ]]; then
  write_model_lock
  log "updated pinned model IDs in $OLLAMA_CONFIG_DIR/models.lock"
fi
