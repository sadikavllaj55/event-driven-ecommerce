import express, { type Express } from 'express';
import type { Logger } from '../observability/logger.ts';
import { requestContext } from './middleware/requestContext.ts';
import { errorHandler, notFound } from './middleware/errors.ts';
import { healthRouter, type HealthCheck } from './routes/health.ts';
import { chatRouter, type ChatMemory } from './routes/chat.ts';
import { conversationsRouter, type ConversationRoutesDeps } from './routes/conversations.ts';
import { actionsRouter } from './routes/actions.ts';
import { notificationsRouter } from './routes/notifications.ts';
import { supportTicketsRouter } from './routes/supportTickets.ts';
import { analyticsRouter } from './routes/analytics.ts';
import { assistantManagementRouter } from './routes/assistantManagement.ts';
import { metricsRouter } from './routes/metrics.ts';
import type pg from 'pg';
import type { ToolRegistry } from '../agent/tools/registry.ts';
import type { Assistant } from '../agent/assistant.ts';
import type { SupportTicketService } from '../support/tickets.ts';
import type { ConversationStore } from '../memory/conversationStore.ts';
import type { AssistantAnalyticsService } from '../support/analytics.ts';
import type { PromptVariantService } from '../support/promptVariants.ts';
import type { KnowledgeManagementService } from '../rag/knowledgeManagement.ts';
import type { AssistantMetrics } from '../observability/metrics.ts';
import type { OnlineEvaluationService } from '../evals/onlineEvaluation.ts';
import { mcpRouter, type McpRouterDeps } from './routes/mcp.ts';
import { imageSearchRouter } from './routes/imageSearch.ts';
import type { LlmGateway } from '../llm/router.ts';

export interface AppDeps {
  logger: Logger;
  checks: Record<string, HealthCheck>;
  readyTimeoutMs: number;
  circuits?: () => unknown;
  isShuttingDown: () => boolean;
  version?: string;
  assistant?: Pick<Assistant, 'run'>;
  imageSearch?: Pick<LlmGateway, 'chat'>;
  maxMessageChars?: number;
  actions?: Pick<ToolRegistry, 'confirm'>;
  notificationsPool?: pg.Pool;
  supportTickets?: { service: SupportTicketService; conversations: Pick<ConversationStore, 'invalidate'> };
  analytics?: AssistantAnalyticsService;
  assistantManagement?: { prompts: PromptVariantService; knowledge: KnowledgeManagementService };
  memory?: ChatMemory;
  admission?: import('../resilience/semaphore.ts').Semaphore;
  conversations?: ConversationRoutesDeps;
  metrics?: AssistantMetrics;
  onlineEvaluation?: Pick<OnlineEvaluationService, 'sample'>;
  mcp?: McpRouterDeps;
}

/** Builds the HTTP app from injected dependencies (no I/O here, so it is trivially testable). */
export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  // Only reachable through the API gateway / compose network.
  app.set('trust proxy', 'loopback, linklocal, uniquelocal');

  if (deps.metrics) app.use(metricsRouter(deps.metrics));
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

  if (deps.assistant) app.use(chatRouter(deps.assistant, deps.maxMessageChars ?? 2_000, deps.memory, deps.admission, deps.metrics, deps.onlineEvaluation));
  if (deps.imageSearch) app.use(imageSearchRouter(deps.imageSearch));
  if (deps.conversations) app.use(conversationsRouter(deps.conversations, deps.metrics));
  if (deps.actions) app.use(actionsRouter(deps.actions));
  if (deps.notificationsPool) app.use(notificationsRouter(deps.notificationsPool));
  if (deps.supportTickets) app.use(supportTicketsRouter(deps.supportTickets.service, deps.supportTickets.conversations));
  if (deps.analytics) app.use(analyticsRouter(deps.analytics));
  if (deps.assistantManagement) app.use(assistantManagementRouter(deps.assistantManagement.prompts, deps.assistantManagement.knowledge));
  if (deps.mcp) app.use(mcpRouter(deps.mcp));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
