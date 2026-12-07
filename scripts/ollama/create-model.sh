#!/usr/bin/env bash
# Builds the custom assistant model from services/assistant-service/ollama/Modelfile.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
wait_for_ollama

has_model "$ASSISTANT_MODEL_AGENT" || { warn "base model $ASSISTANT_MODEL_AGENT missing, run pull-models.sh first"; exit 1; }

ollama create "$ASSISTANT_MODEL_CUSTOM" -f "$OLLAMA_CONFIG_DIR/Modelfile"
log "✓ built $ASSISTANT_MODEL_CUSTOM"
