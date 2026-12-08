# Assistant service runbook

Operational procedures for the assistant and its local Ollama runtime. Compose
commands below run from the repository root. The `ai` profile uses CPU Ollama;
the `ai-gpu` profile uses NVIDIA Ollama. For service topology and configuration,
see the [assistant README](../services/assistant-service/README.md).

## Initial checks

Record the UTC start time, deployment revision, and model pins before changing
anything. Check the service and its dependencies:

```sh
docker compose --profile ai ps
curl -fsS http://localhost:8086/health
curl -i http://localhost:8086/ready
curl -fsS http://localhost:8086/metrics
docker compose --profile ai logs --since=15m --tail=300 assistant-service ollama-cpu ollama-init
```

For the GPU profile, replace `--profile ai` with `--profile ai-gpu` and
`ollama-cpu` with `ollama`. `/health` confirms only that the assistant process
is alive. `/ready` checks Ollama and its required models, PostgreSQL, Redis,
and RabbitMQ; its response identifies failed checks. `/metrics` exposes
process-level Prometheus metrics.

On macOS with native Ollama, check `brew services list`, `ollama list`, and
`curl -fsS http://localhost:11434/api/tags`. Do not include chat contents or
credentials when collecting logs; assistant logs are designed to omit raw
messages.

## Restart Ollama

Restart only the unhealthy component first; a restart can interrupt active
assistant requests.

**Native macOS Ollama:**

```sh
brew services restart ollama
ollama list
curl -fsS http://localhost:11434/api/tags
```

**Docker Compose CPU:**

```sh
docker compose --profile ai restart ollama-cpu
curl -fsS http://localhost:11435/api/tags
```

**Docker Compose NVIDIA:**

```sh
docker compose --profile ai-gpu restart ollama
curl -fsS http://localhost:11434/api/tags
```

After Ollama responds, recheck `http://localhost:8086/ready`. Restart
`assistant-service` only if readiness remains unhealthy. If its environment
configuration changed, recreate it instead of using `restart` so Compose loads
the updated values:

```sh
docker compose --profile ai restart assistant-service
curl -i http://localhost:8086/ready
```

For changed `models.env` values, use
`docker compose --profile ai up -d --force-recreate assistant-service`.

`ollama-init` is a one-shot model initialization job, not the Ollama server.
Restarting Ollama does not require rerunning it when the models are already
present. After a host reboot, rerun
[`setup-macos.sh`](../scripts/ollama/setup-macos.sh) on macOS because its
`launchctl` tuning does not persist across reboot.

## Re-index knowledge and products

With the assistant running, re-ingest file-managed knowledge documents from
the mounted knowledge directory:

```sh
docker compose --profile ai exec assistant-service npm run kb:ingest
docker compose --profile ai exec assistant-service npm run kb:eval
```

The normal ingest is checksum-based and safe to repeat. To force re-chunking
and re-embedding of file-managed documents:

```sh
docker compose --profile ai exec assistant-service npm run kb:ingest -- --force
```

`--force` does not re-embed admin-managed documents; edit and save those through
Admin → Assistant Management. Do not use `--no-context` as a recovery shortcut:
it changes the text being embedded and can affect retrieval quality. For an
embedding-model change, follow the
[vector-store migration plan](./assistant-vector-store.md) instead of
re-embedding the live tables in place.

Product embeddings are reconciled by `assistant-service` at startup and every
six hours by default. Restarting that service triggers a full reconciliation.
The separate `assistant-indexer` container runs the knowledge-base ingest job;
restarting it does not trigger product reconciliation.

## Rotate or refresh models

Model names and required/optional groups are configured in
[`models.env`](../services/assistant-service/ollama/models.env); expected
digests are recorded in
[`models.lock`](../services/assistant-service/ollama/models.lock). Normal
pulls verify those pins. Do not bypass a digest mismatch by deleting the lock
or pulling an unreviewed mutable tag.

On macOS, the supported update procedure restarts Ollama, pulls models, rebuilds
the custom model, updates the lock, and warms the models:

```sh
scripts/ollama/setup-macos.sh --update
```

Add `--optional` to also refresh optional models. Review the `models.env` and
`models.lock` changes, run the relevant model and retrieval evaluations, and
retain a known-good rollback option before promoting the update.

For the CPU Compose profile, run the one-shot initializer with update enabled:

```sh
docker compose --profile ai run --rm --entrypoint /bin/bash ollama-init \
  -c '/scripts/pull-models.sh --update && /scripts/create-model.sh --update'
```

Add `--optional` to the `pull-models.sh` arguments to include optional models.
For NVIDIA, select the GPU endpoint explicitly:

```sh
ASSISTANT_OLLAMA_URL=http://ollama:11434 \
docker compose --profile ai-gpu run --rm --entrypoint /bin/bash ollama-init \
  -c '/scripts/pull-models.sh --update && /scripts/create-model.sh --update'
```

After a model update, restart the matching Ollama service to load refreshed
weights. If `models.env` changed, recreate `assistant-service` so Compose
applies the new environment. For CPU Compose:

```sh
docker compose --profile ai restart ollama-cpu
docker compose --profile ai up -d --force-recreate assistant-service
curl -i http://localhost:8086/ready
docker compose --profile ai exec assistant-service npm run kb:eval
```

For NVIDIA, use `docker compose --profile ai-gpu restart ollama` and
`docker compose --profile ai-gpu up -d --force-recreate assistant-service`.
Check readiness, retrieval quality, latency, and errors before returning
traffic. An embedding-model change is a data migration: use the shadow-version
procedure in the
[vector-store plan](./assistant-vector-store.md); changing the setting and
restarting alone is unsafe.

## Incident handling

Prometheus alert thresholds and SLOs are documented in
[Assistant SLOs](./assistant/slos.md). The Compose Prometheus UI is
`http://localhost:9092`; alerts are listed at `/alerts`. Alert rules are
evaluated there, but notification delivery is not configured by default.

| Symptom | First response |
|---|---|
| `/ready` is 503 | Read the per-dependency checks. Inspect `docker compose ps` and logs for the failed dependency. Restore that dependency, then recheck readiness. |
| Ollama down or required model missing | Check Ollama logs and `/api/tags` (CPU Compose: port 11435; GPU: 11434; native macOS: 11434). Check `ollama-init` logs for pull or digest errors. Do not delete the Ollama volume. |
| TTFT/response latency high or queue saturated | Check `assistant_ttft_seconds`, `assistant_response_seconds`, and `ollama_queue_depth` on `/metrics`; inspect host/GPU capacity and Ollama logs. Avoid increasing concurrency without a load test. |
| Chat errors or tool failures | Use request IDs and UTC timestamps to correlate assistant logs; check API gateway and the relevant product, order, cart, or user service. Do not use raw user messages as diagnostic log data. |
| Negative feedback or moderation spike | Review aggregate feedback and moderation metrics. Do not disable guardrails. If a prompt experiment is the likely cause, turn off `assistant_prompt_rollout_enabled` in Admin → Settings; traffic returns to the baseline prompt within five seconds. |
| Retrieval quality regresses | Run `npm run kb:eval`, check recent knowledge edits and model pins, and compare the latest known-good retrieval/model configuration. Avoid destructive re-indexing until the vector-store backup is verified. |

For each incident, record the UTC timeline, affected service, revision/model
pins, relevant request IDs, observed metrics, mitigation, and recovery checks.
Do not run `docker compose down -v` as a restart procedure: it deletes
persistent database, Ollama, and observability data. See the
[vector-store backup and restore guide](./assistant-vector-store.md) before
restoring assistant vectors.
