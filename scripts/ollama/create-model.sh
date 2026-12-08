#!/usr/bin/env bash
# Builds the custom assistant model from services/assistant-service/ollama/Modelfile.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
update=0
for arg in "$@"; do
  case "$arg" in
    --update) update=1 ;;
    --optional) ;;
    *) warn "unknown argument: $arg"; exit 2 ;;
  esac
done

wait_for_ollama

has_model "$ASSISTANT_MODEL_AGENT" || { warn "base model $ASSISTANT_MODEL_AGENT missing, run pull-models.sh first"; exit 1; }

expected="$(locked_model_id "$ASSISTANT_MODEL_CUSTOM")"
installed="$(model_id "$ASSISTANT_MODEL_CUSTOM")"
if [[ "$update" == "0" ]]; then
  if [[ -z "$expected" ]]; then
    warn "no pinned model ID for $(full_name "$ASSISTANT_MODEL_CUSTOM"); review the new version and run with --update"
    exit 1
  fi
  if [[ -n "$installed" ]]; then
    if [[ "$installed" != "$expected" ]]; then
      warn "custom model ID changed: expected $expected, found $installed; review and run with --update"
      exit 1
    fi
    log "✓ $ASSISTANT_MODEL_CUSTOM matches pinned ID $expected"
    exit 0
  fi
fi

ollama create "$ASSISTANT_MODEL_CUSTOM" -f "$OLLAMA_CONFIG_DIR/Modelfile"
installed="$(model_id "$ASSISTANT_MODEL_CUSTOM")"
[[ -n "$installed" ]] || { warn "failed to read the custom model ID"; exit 1; }
if [[ "$update" == "0" && -n "$expected" && "$installed" != "$expected" ]]; then
  warn "custom model ID does not match its pin: expected $expected, found $installed; review and run with --update"
  exit 1
fi
if [[ "$update" == "1" ]]; then
  write_model_lock
fi
log "✓ built $ASSISTANT_MODEL_CUSTOM"
