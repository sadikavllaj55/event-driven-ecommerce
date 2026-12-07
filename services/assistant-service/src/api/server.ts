import express, { type Express } from 'express';
import type { Logger } from '../observability/logger.ts';
import { requestContext } from './middleware/requestContext.ts';
import { errorHandler, notFound } from './middleware/errors.ts';
import { healthRouter, type HealthCheck } from './routes/health.ts';
import { chatRouter, type ChatMemory } from './routes/chat.ts';
import { conversationsRouter, type ConversationRoutesDeps } from './routes/conversations.ts';
import { actionsRouter } from './routes/actions.ts';
import { notificationsRouter } from './routes/notifications.ts';
import type pg from 'pg';
import type { ToolRegistry } from '../agent/tools/registry.ts';
import type { Assistant } from '../agent/assistant.ts';

export interface AppDeps {
  logger: Logger;
  checks: Record<string, HealthCheck>;
  readyTimeoutMs: number;
  circuits?: () => unknown;
  isShuttingDown: () => boolean;
  version?: string;
  assistant?: Pick<Assistant, 'run'>;
  maxMessageChars?: number;
  actions?: Pick<ToolRegistry, 'confirm'>;
  notificationsPool?: pg.Pool;
  memory?: ChatMemory;
  admission?: import('../resilience/semaphore.ts').Semaphore;
  conversations?: ConversationRoutesDeps;
}

/** Builds the HTTP app from injected dependencies (no I/O here, so it is trivially testable). */
export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  // Only reachable through the API gateway / compose network.
  app.set('trust proxy', 'loopback, linklocal, uniquelocal');

  app.use(requestContext(deps.logger));
  app.use(express.json({ limit: '64kb' }));

  app.use(
    healthRouter({
      checks: deps.checks,
      timeoutMs: deps.readyTimeoutMs,
      isShuttingDown: deps.isShuttingDown,
      version: deps.version ?? '0.1.0',
      circuits: deps.circuits,
    }),
  );

  if (deps.assistant) app.use(chatRouter(deps.assistant, deps.maxMessageChars ?? 2_000, deps.memory, deps.admission));
  if (deps.conversations) app.use(conversationsRouter(deps.conversations));
  if (deps.actions) app.use(actionsRouter(deps.actions));
  if (deps.notificationsPool) app.use(notificationsRouter(deps.notificationsPool));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
