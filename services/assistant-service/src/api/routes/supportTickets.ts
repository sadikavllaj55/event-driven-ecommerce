import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../middleware/errors.ts';
import type { ConversationStore } from '../../memory/conversationStore.ts';
import {
  SupportTicketConflictError,
  SupportTicketNotFoundError,
  SupportTicketService,
} from '../../support/tickets.ts';

const ticketIdSchema = z.object({ id: z.uuid() });

function adminOf(userId: string | undefined): string {
  if (!userId) throw new HttpError(401, 'unauthorized', 'missing X-User-ID (requests must come through the API gateway)');
  return userId;
}

function mapTicketError(err: unknown): never {
  if (err instanceof SupportTicketNotFoundError) throw new HttpError(404, 'not_found', err.message);
  if (err instanceof SupportTicketConflictError) throw new HttpError(409, 'conflict', err.message);
  throw err;
}

export function supportTicketsRouter(service: SupportTicketService, conversations: Pick<ConversationStore, 'invalidate'>): Router {
  const router = Router();

  router.get('/admin/support-tickets', async (req, res) => {
    adminOf(req.ctx.userId);
    const query = z
      .object({
        status: z.enum(['open', 'claimed', 'resolved']).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
      })
      .parse(req.query);
    res.json({ tickets: await service.list(query.status, query.limit) });
  });

  router.get('/admin/support-tickets/:id', async (req, res) => {
    adminOf(req.ctx.userId);
    try {
      res.json(await service.get(ticketIdSchema.parse(req.params).id));
    } catch (err) {
      mapTicketError(err);
    }
  });

  router.post('/admin/support-tickets/:id/claim', async (req, res) => {
    const adminId = adminOf(req.ctx.userId);
    try {
      res.json(await service.claim(ticketIdSchema.parse(req.params).id, adminId));
    } catch (err) {
      mapTicketError(err);
    }
  });

  router.post('/admin/support-tickets/:id/replies', async (req, res) => {
    const adminId = adminOf(req.ctx.userId);
    const { message } = z.object({ message: z.string().trim().min(1).max(4_000) }).strict().parse(req.body);
    try {
      const reply = await service.reply(ticketIdSchema.parse(req.params).id, adminId, message);
      await conversations.invalidate(reply.conversationId);
      res.status(201).json({ id: reply.messageId, content: reply.content });
    } catch (err) {
      mapTicketError(err);
    }
  });

  router.post('/admin/support-tickets/:id/resolve', async (req, res) => {
    adminOf(req.ctx.userId);
    try {
      res.json(await service.resolve(ticketIdSchema.parse(req.params).id));
    } catch (err) {
      mapTicketError(err);
    }
  });

  return router;
}
