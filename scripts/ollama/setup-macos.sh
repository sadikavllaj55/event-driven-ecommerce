#!/usr/bin/env bash
# One-shot native macOS setup (Metal GPU): install, tune, start, pull, build, warm.
# Usage: scripts/ollama/setup-macos.sh [--optional] [--update]
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

[[ "$(uname)" == "Darwin" ]] || { warn "macOS only; on Linux use: docker compose --profile ai up"; exit 1; }

if ! command -v ollama >/dev/null 2>&1; then
  log "installing ollama via Homebrew"
  brew install ollama
fi

# launchd agents (brew services) inherit variables set with launchctl setenv.
log "applying server tuning from ollama.env"
while IFS='=' read -r key value; do
  [[ -z "$key" || "$key" == \#* ]] && continue
  launchctl setenv "$key" "$value"
  log "   $key=$value"
done <"$OLLAMA_CONFIG_DIR/ollama.env"

log "(re)starting ollama service"
brew services restart ollama >/dev/null
wait_for_ollama

"$(dirname "${BASH_SOURCE[0]}")/pull-models.sh" "$@"
"$(dirname "${BASH_SOURCE[0]}")/create-model.sh" "$@"
"$(dirname "${BASH_SOURCE[0]}")/warm.sh"
log "done. Benchmark with: node scripts/bench-models.ts"
