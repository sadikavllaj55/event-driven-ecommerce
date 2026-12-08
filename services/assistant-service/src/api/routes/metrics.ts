import { Router } from 'express';
import type { AssistantMetrics } from '../../observability/metrics.ts';

export function metricsRouter(metrics: AssistantMetrics): Router {
  const router = Router();
  router.get('/metrics', async (_req, res, next) => {
    try {
      res.setHeader('Content-Type', metrics.registry.contentType);
      res.send(await metrics.metrics());
    } catch (err) {
      next(err);
    }
  });
  return router;
}
