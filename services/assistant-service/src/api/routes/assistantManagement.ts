import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../middleware/errors.ts';
import { KnowledgeDocumentNotFoundError, KnowledgeDocumentValidationError, KnowledgeManagementService } from '../../rag/knowledgeManagement.ts';
import { PromptVariantNotFoundError, PromptVariantService } from '../../support/promptVariants.ts';

const slugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80);

function adminOf(userId: string | undefined): void {
  if (!userId) throw new HttpError(401, 'unauthorized', 'missing X-User-ID (requests must come through the API gateway)');
}

function mapManagementError(err: unknown): never {
  if (err instanceof KnowledgeDocumentNotFoundError || err instanceof PromptVariantNotFoundError) {
    throw new HttpError(404, 'not_found', err.message);
  }
  if (err instanceof KnowledgeDocumentValidationError || err instanceof RangeError) {
    throw new HttpError(400, 'validation_error', err.message);
  }
  throw err;
}

export function assistantManagementRouter(prompts: PromptVariantService, knowledge: KnowledgeManagementService): Router {
  const router = Router();

  router.get('/admin/assistant-prompts', async (req, res) => {
    adminOf(req.ctx.userId);
    res.json({ variants: await prompts.list() });
  });

  router.post('/admin/assistant-prompts', async (req, res) => {
    adminOf(req.ctx.userId);
    const body = z.object({
      name: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/),
      instructions: z.string().trim().min(1).max(6_000),
    }).strict().parse(req.body);
    try {
      res.status(201).json(await prompts.create(body.name, body.instructions));
    } catch (err) {
      mapManagementError(err);
    }
  });

  router.put('/admin/assistant-prompts/traffic', async (req, res) => {
    adminOf(req.ctx.userId);
    const { allocations } = z.object({
      allocations: z.array(z.object({ id: z.uuid(), trafficPercent: z.number().int().min(0).max(100) }).strict()).max(50),
    }).strict().parse(req.body);
    try {
      await prompts.setTraffic(allocations);
      res.status(204).end();
    } catch (err) {
      mapManagementError(err);
    }
  });

  router.get('/admin/knowledge-documents', async (req, res) => {
    adminOf(req.ctx.userId);
    res.json({ documents: await knowledge.list() });
  });

  router.get('/admin/knowledge-documents/:slug', async (req, res) => {
    adminOf(req.ctx.userId);
    const slug = slugSchema.parse(req.params.slug);
    try {
      res.json(await knowledge.get(slug));
    } catch (err) {
      mapManagementError(err);
    }
  });

  router.put('/admin/knowledge-documents/:slug', async (req, res) => {
    adminOf(req.ctx.userId);
    const slug = slugSchema.parse(req.params.slug);
    const { markdown } = z.object({ markdown: z.string().min(1).max(60_000) }).strict().parse(req.body);
    try {
      res.json(await knowledge.save(slug, markdown));
    } catch (err) {
      mapManagementError(err);
    }
  });

  router.patch('/admin/knowledge-documents/:slug/status', async (req, res) => {
    adminOf(req.ctx.userId);
    const slug = slugSchema.parse(req.params.slug);
    const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(req.body);
    try {
      res.json(await knowledge.setEnabled(slug, enabled));
    } catch (err) {
      mapManagementError(err);
    }
  });

  return router;
}
