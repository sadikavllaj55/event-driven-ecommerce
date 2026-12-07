#!/usr/bin/env bash
# Shared helpers for Ollama scripts. Source, don't execute.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OLLAMA_CONFIG_DIR="${OLLAMA_CONFIG_DIR:-$REPO_ROOT/services/assistant-service/ollama}"
OLLAMA_URL="${OLLAMA_URL:-http://localhost:11434}"
# The ollama CLI talks to the server at OLLAMA_HOST (works for native and for the compose init job).
export OLLAMA_HOST="$OLLAMA_URL"

# shellcheck source=/dev/null
source "$OLLAMA_CONFIG_DIR/models.env"

log() { printf '\033[1;32m[ollama]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[ollama]\033[0m %s\n' "$*" >&2; }

wait_for_ollama() {
  local tries="${1:-60}"
  for ((i = 1; i <= tries; i++)); do
    if ollama list >/dev/null 2>&1; then
      log "Ollama ready at $OLLAMA_URL"
      return 0
    fi
    sleep 1
  done
  warn "Ollama not reachable at $OLLAMA_URL after ${tries}s"
  return 1
}

# Normalizes "bge-m3" -> "bge-m3:latest" to match `ollama list` names.
full_name() { [[ "$1" == *:* ]] && echo "$1" || echo "$1:latest"; }

has_model() {
  ollama list | awk 'NR > 1 { print $1 }' | grep -qxF "$(full_name "$1")"
}
