import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../middleware/errors.ts';
import { AssistantAnalyticsService } from '../../support/analytics.ts';

export function analyticsRouter(analytics: AssistantAnalyticsService): Router {
  const router = Router();

  router.get('/admin/assistant-analytics', async (req, res) => {
    if (!req.ctx.userId) {
      throw new HttpError(401, 'unauthorized', 'missing X-User-ID (requests must come through the API gateway)');
    }
    const { days } = z.object({ days: z.coerce.number().int().refine((value) => [7, 30, 90].includes(value), 'must be 7, 30, or 90').default(30) }).parse(req.query);
    res.json(await analytics.dashboard(days));
  });

  return router;
}
