import { Router } from 'express';
import { z } from 'zod';
import type { ToolRegistry } from '../../agent/tools/registry.ts';
import { HttpError } from '../middleware/errors.ts';

const params = z.object({ id: z.uuid() });

/** Executes a write action the agent proposed, after the user clicks Confirm (docs/assistant/scope.md). */
export function actionsRouter(registry: Pick<ToolRegistry, 'confirm'>): Router {
  const router = Router();
  router.post('/assistant/actions/:id/confirm', async (req, res) => {
    const userId = req.ctx.userId;
    if (!userId) throw new HttpError(401, 'unauthorized', 'missing X-User-ID (requests must come through the API gateway)');
    const { id } = params.parse(req.params);
    const controller = new AbortController();
    res.on('close', () => !res.writableEnded && controller.abort());
    const result = await registry.confirm(id, { userId, signal: controller.signal, log: req.ctx.log });
    const status = result.status === 'executed' ? 200 : result.status === 'not_found' ? 404 : 502;
    res.status(status).json(result);
  });
  return router;
}
