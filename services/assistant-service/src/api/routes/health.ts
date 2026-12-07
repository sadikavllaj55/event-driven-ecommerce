import { Router } from 'express';
import { withTimeout } from '../../infra/timeout.ts';

export type HealthCheck = () => Promise<unknown>;

export interface CheckResult {
  status: 'up' | 'down';
  latencyMs: number;
  error?: string;
}

export async function runChecks(checks: Record<string, HealthCheck>, timeoutMs: number): Promise<Record<string, CheckResult>> {
  const entries = await Promise.all(
    Object.entries(checks).map(async ([name, check]): Promise<[string, CheckResult]> => {
      const start = performance.now();
      try {
        await withTimeout(check(), timeoutMs, name);
        return [name, { status: 'up', latencyMs: Math.round(performance.now() - start) }];
      } catch (err) {
        return [name, { status: 'down', latencyMs: Math.round(performance.now() - start), error: (err as Error).message }];
      }
    }),
  );
  return Object.fromEntries(entries);
}

export interface HealthRouterOptions {
  checks: Record<string, HealthCheck>;
  timeoutMs: number;
  isShuttingDown: () => boolean;
  version: string;
  /** Resilience state (circuit breakers, queues) for operators; informational, doesn't affect readiness. */
  circuits?: () => unknown;
}

export function healthRouter({ checks, timeoutMs, isShuttingDown, version, circuits }: HealthRouterOptions): Router {
  const router = Router();
  const startedAt = Date.now();

  // Liveness: the process is running and the event loop responds. No dependency checks,
  // so an outage of Ollama/Postgres never causes the orchestrator to restart this container.
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'assistant-service', version, uptimeSeconds: Math.round((Date.now() - startedAt) / 1000) });
  });

  // Readiness: all dependencies reachable. Returns 503 while draining on shutdown.
  router.get('/ready', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (isShuttingDown()) {
      return res.status(503).json({ status: 'shutting_down', checks: {} });
    }
    const results = await runChecks(checks, timeoutMs);
    const ready = Object.values(results).every((r) => r.status === 'up');
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not_ready', checks: results, ...(circuits ? { resilience: circuits() } : {}) });
  });

  return router;
}
