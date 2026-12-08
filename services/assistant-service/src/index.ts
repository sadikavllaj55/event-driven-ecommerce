import { stopTracing } from './instrumentation.ts';
import type { Server } from 'node:http';
import { ConfigError, loadConfig, type Config } from './config.ts';
import { createLogger } from './observability/logger.ts';
import { LangfuseScoreClient } from './observability/langfuse.ts';
import { createPgPool, pingPostgres } from './infra/postgres.ts';
import { createRedis, pingRedis } from './infra/redis.ts';
import { RabbitConnection } from './events/rabbitmq.ts';
import { LlmClient } from './llm/ollamaClient.ts';
import { createApp } from './api/server.ts';
import { Assistant } from './agent/assistant.ts';
import { DEFAULT_SETTINGS } from './agent/deps.ts';
import { ToolRegistry } from './agent/tools/registry.ts';
import { SupportTicketService, createTicketAnalyzer } from './support/tickets.ts';
import { AssistantAnalyticsService } from './support/analytics.ts';
import { PromptVariantService } from './support/promptVariants.ts';
import { HeuristicInputGuard } from './guardrails/inputGuard.ts';
import { RegexOutputFilter } from './guardrails/outputFilter.ts';
import { LlamaGuardModerator } from './guardrails/moderation.ts';
import { buildAnswerEvalRouter, buildHostPool, buildKnowledgeBase, buildModelRouter } from './rag/factory.ts';
import { RedisEmbeddingCache } from './rag/embeddingCache.ts';
import { SemanticCache } from './cache/semanticCache.ts';
import { Semaphore } from './resilience/semaphore.ts';
import { withAdvisoryLock } from './resilience/advisoryLock.ts';
import { PROMPT_VERSION } from './agent/prompts.ts';
import { runMigrations } from './infra/migrations.ts';
import { ingestDirectory } from './rag/ingest.ts';
import { KnowledgeManagementService } from './rag/knowledgeManagement.ts';
import { Outbox, OutboxRelay } from './events/outbox.ts';
import { EventConsumer } from './events/consumer.ts';
import { registerOrderHandlers } from './events/handlers/orders.ts';
import { registerProductHandlers } from './events/handlers/products.ts';
import { registerKnowledgeHandlers } from './events/handlers/knowledge.ts';
import { CategoryCatalog } from './clients/categories.ts';
import { ProductIndexer } from './products/indexer.ts';
import { ProductSemanticSearch } from './products/semanticSearch.ts';
import { ConversationStore, RedisShortTermCache } from './memory/conversationStore.ts';
import { UserMemory } from './memory/userMemory.ts';
import { createSummarizer } from './memory/summarizer.ts';
import { MarketplaceClient } from './clients/marketplace.ts';
import { createMarketplaceTools } from './agent/tools/marketplace.ts';
import { RedisPendingActionStore } from './agent/tools/pendingActions.ts';
import { RedisToolRateLimiter } from './agent/tools/rateLimiter.ts';
import { AssistantMetrics } from './observability/metrics.ts';
import { OnlineEvaluationService } from './evals/onlineEvaluation.ts';

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  // Fail fast with a clear message; the logger isn't configured yet.
  console.error(err instanceof ConfigError ? err.message : err);
  process.exit(1);
}

const logger = createLogger(config);
if (!config.MCP_JWT_SECRET) logger.info('MCP endpoint disabled; set MCP_JWT_SECRET to the API Gateway JWT_SECRET to enable it');
const langfuseScorer =
  config.LANGFUSE_BASE_URL && config.LANGFUSE_PUBLIC_KEY && config.LANGFUSE_SECRET_KEY
    ? new LangfuseScoreClient({
        baseUrl: config.LANGFUSE_BASE_URL,
        publicKey: config.LANGFUSE_PUBLIC_KEY,
        secretKey: config.LANGFUSE_SECRET_KEY,
      })
    : undefined;

const pg = createPgPool(config.DATABASE_URL, logger);
const redis = createRedis(config.REDIS_URL, logger);
const rabbit = new RabbitConnection(config.RABBITMQ_URL, config.RABBITMQ_EXCHANGE, logger);
const llm = new LlmClient(config);
rabbit.start();

const ollamaHosts = buildHostPool(config);
const llmRouter = buildModelRouter(config, logger, ollamaHosts);
const marketplace = new MarketplaceClient({
  product: config.PRODUCT_SERVICE_URL,
  order: config.ORDER_SERVICE_URL,
  cart: config.CART_SERVICE_URL,
});
const kb = buildKnowledgeBase(config, pg, logger, llmRouter, ollamaHosts, new RedisEmbeddingCache(redis));
const promptVariants = new PromptVariantService(pg, async () => {
  try {
    const settings = await marketplace.publicSettings();
    if (typeof settings.assistant_prompt_rollout_enabled !== 'boolean') {
      throw new TypeError('assistant_prompt_rollout_enabled must be a boolean');
    }
    return settings.assistant_prompt_rollout_enabled;
  } catch (err) {
    logger.warn(
      { errType: err instanceof Error ? err.name : typeof err },
      'prompt rollout setting unavailable; using the baseline prompt',
    );
    return false;
  }
});
const knowledgeManagement = new KnowledgeManagementService({ pool: pg, embedder: kb.embedder, llm: llmRouter, logger });

// Cached answers are invalidated by any prompt or knowledge-base change (namespace = prompt version + KB checksum).
let kbVersion = { at: 0, value: 'none' };
const semanticCache = new SemanticCache({
  redis,
  embedder: kb.embedder,
  namespace: async (promptVersion = PROMPT_VERSION) => {
    if (Date.now() - kbVersion.at > 60_000) {
      const { rows } = await pg.query<{ v: string | null }>(
        `SELECT md5(string_agg(slug || ':' || checksum || ':' || enabled::text, ',' ORDER BY slug)) AS v
         FROM kb_documents`,
      );
      kbVersion = { at: Date.now(), value: (rows[0]?.v ?? 'none').slice(0, 12) };
    }
    return `${promptVersion}:${kbVersion.value}`;
  },
});
const admission = new Semaphore({ name: 'chat', limit: config.CHAT_MAX_CONCURRENT, maxQueue: config.CHAT_MAX_QUEUE, maxWaitMs: config.CHAT_MAX_WAIT_MS });

const outbox = new Outbox(pg);
const relay = new OutboxRelay({ pool: pg, rabbit, logger });
outbox.onEnqueue(() => relay.nudge());
const handoffService = new SupportTicketService({ pool: pg, outbox, analyze: createTicketAnalyzer(llmRouter), logger });
const assistantAnalytics = new AssistantAnalyticsService(pg);
const onlineEvaluation =
  config.NODE_ENV === 'production' && config.ONLINE_EVAL_SAMPLE_RATE > 0
    ? new OnlineEvaluationService({
        pool: pg,
        llm: buildAnswerEvalRouter(config, logger, ollamaHosts),
        logger,
        sampleRate: config.ONLINE_EVAL_SAMPLE_RATE,
      })
    : undefined;
const categories = new CategoryCatalog(marketplace);
const productIndexer = new ProductIndexer({ client: marketplace, categories, pool: pg, embedder: kb.embedder, logger });
const semanticProducts = new ProductSemanticSearch({ pool: pg, embedder: kb.embedder });
const reingestKnowledge = () => ingestDirectory(config.KNOWLEDGE_DIR, { pool: pg, embedder: kb.embedder, llm: llmRouter, logger });

const conversations = new ConversationStore({ pool: pg, cache: new RedisShortTermCache(redis) });
const userMemory = new UserMemory(pg);
const summarize = createSummarizer(llmRouter);

const consumer = new EventConsumer({ rabbit, pool: pg, logger });
registerOrderHandlers(consumer);
registerProductHandlers(consumer, productIndexer);
registerKnowledgeHandlers(consumer, reingestKnowledge, logger);
const marketplaceTools = createMarketplaceTools({
  client: marketplace,
  handoff: handoffService,
  categories,
  semantic: config.PRODUCT_SEMANTIC_SEARCH ? semanticProducts : undefined,
  orderFailureReason: async (orderId) =>
    (await pg.query<{ reason: string | null }>('SELECT reason FROM assistant_order_projection WHERE order_id = $1', [orderId])).rows[0]?.reason ?? null,
});
const tools = new ToolRegistry(
  marketplaceTools,
  config.AGENT_TOOL_TIMEOUT_MS,
  new RedisPendingActionStore(redis),
  new RedisToolRateLimiter(redis, config.AGENT_TOOL_RATE_LIMIT, config.AGENT_TOOL_RATE_WINDOW_SECONDS),
);
let ollamaAvailability: boolean | undefined;
const metrics = new AssistantMetrics({
  toolNames: marketplaceTools.map((tool) => tool.name),
  ollamaQueueDepth: () => Object.values(llmRouter.queues).reduce((depth, queue) => depth + queue.waiting, 0),
  ollamaUp: () => ollamaAvailability === true,
});
const moderator = new LlamaGuardModerator(llmRouter, (stage) => metrics.recordModerationBlock(stage));

const assistant = new Assistant({
  llm: llmRouter,
  tools,
  retriever: kb.retriever,
  inputGuard: new HeuristicInputGuard(config.MAX_MESSAGE_CHARS, moderator),
  outputFilter: new RegexOutputFilter(moderator),
  handoff: handoffService,
  promptVariants,
  semanticCache: config.SEMANTIC_CACHE ? semanticCache : undefined,
  admission,
  settings: {
    ...DEFAULT_SETTINGS,
    maxToolIterations: config.AGENT_MAX_TOOL_ITERATIONS,
    maxParallelTools: config.AGENT_MAX_PARALLEL_TOOLS,
    historyTurns: config.AGENT_HISTORY_TURNS,
    minIntentConfidence: config.AGENT_MIN_INTENT_CONFIDENCE,
    verifyGrounding: config.AGENT_VERIFY_GROUNDING,
    verifyRole: config.AGENT_VERIFY_ROLE,
  },
});

let shuttingDown = false;

const app = createApp({
  logger,
  readyTimeoutMs: config.READY_CHECK_TIMEOUT_MS,
  metrics,
  assistant,
  imageSearch: llmRouter,
  admission,
  actions: tools,
  memory: {
    conversations,
    factsFor: (userId) => userMemory.factsFor(userId),
    // Off the hot path: summarization and preference learning run after the response has ended.
    afterTurn: ({ userId, conversationId, userMessageId, message, log }) => {
      setImmediate(() => {
        void conversations.maybeSummarize(conversationId, summarize).catch((err: Error) => log.warn({ errType: err.name }, 'summarization failed'));
        void userMemory.learn(userId, userMessageId, message, llmRouter).catch((err: Error) => log.warn({ errType: err.name }, 'memory extraction failed'));
      });
    },
  },
  conversations: { pool: pg, conversations, memory: userMemory, outbox, langfuse: langfuseScorer },
  supportTickets: { service: handoffService, conversations },
  analytics: assistantAnalytics,
  onlineEvaluation,
  assistantManagement: { prompts: promptVariants, knowledge: knowledgeManagement },
  mcp: config.MCP_JWT_SECRET
    ? {
        registry: tools,
        tools: marketplaceTools,
        jwtSecret: config.MCP_JWT_SECRET,
        allowedHostnames: config.MCP_ALLOWED_HOSTS,
        allowedOrigins: config.MCP_ALLOWED_ORIGINS,
      }
    : undefined,
  maxMessageChars: config.MAX_MESSAGE_CHARS,
  isShuttingDown: () => shuttingDown,
  notificationsPool: pg,
  circuits: () => ({ ollama: ollamaHosts.snapshot(), services: marketplace.circuits(), llmQueues: llmRouter.queues, chat: { active: admission.active, waiting: admission.waiting, limit: admission.o.limit } }),
  checks: {
    ollama: () => llm.ping(),
    postgres: () => pingPostgres(pg),
    redis: () => pingRedis(redis),
    rabbitmq: () => rabbit.ping(),
  },
});

// Background work: migrations first, then consumers, relay, KB ingestion and product index reconciliation.
const background: NodeJS.Timeout[] = [];
void (async () => {
  try {
    const applied = await runMigrations(pg);
    if (applied.length) logger.info({ applied }, 'migrations applied');
  } catch (err) {
    logger.error({ errType: (err as Error).name }, 'migrations failed; event processing and the knowledge base are disabled');
    return;
  }
  consumer.start();
  relay.start();
  if (onlineEvaluation) {
    const processOnlineEvaluation = () => {
      void onlineEvaluation.processNext().catch((err: Error) => logger.error({ errType: err.name }, 'online evaluation worker failed'));
    };
    processOnlineEvaluation();
    background.push(setInterval(processOnlineEvaluation, 60_000));
  }
  background.push(
    setInterval(() => void Promise.all([consumer.purgeProcessed(), relay.purgePublished()]).catch(() => {}), 6 * 3_600_000),
    // Retention (ADR 0005).
    setInterval(
      () => void withAdvisoryLock(pg, 'assistant:retention', () => conversations.purgeExpired()).then((r) => r.ran && logger.info(r.result, 'retention purge')).catch((err: Error) => logger.error({ errType: err.name }, 'retention purge failed')),
      24 * 3_600_000,
    ),
  );
  if (config.KB_INGEST_ON_START) {
    const locked = await withAdvisoryLock(pg, 'assistant:kb-ingest', reingestKnowledge).catch((err: Error) => {
      logger.error({ errType: err.name }, 'knowledge ingestion failed');
      return { ran: false as const };
    });
    const report = locked.ran ? locked.result : undefined;
    if (!locked.ran) logger.info('knowledge ingestion skipped (another replica holds the lock or it failed)');
    if (report) logger.info({ ingested: report.ingested, unchanged: report.unchanged.length, removed: report.removed, failed: report.failed, chunks: report.chunks }, 'knowledge base ready');
  }
  if (config.PRODUCT_INDEX_RECONCILE_MS > 0) {
    // Failures (e.g. product-service restarting) retry with backoff instead of waiting a full interval.
    const reconcile = (attempt = 0): void => {
      withAdvisoryLock(pg, 'assistant:product-reconcile', () => productIndexer.reconcile()).catch((err: Error) => {
        const delay = Math.min(600_000, 30_000 * 2 ** attempt);
        logger.warn({ errType: err.name, retryInMs: delay }, 'product index reconciliation failed');
        setTimeout(() => reconcile(attempt + 1), delay).unref();
      });
    };
    reconcile();
    background.push(setInterval(() => reconcile(), config.PRODUCT_INDEX_RECONCILE_MS));
  }
  background.forEach((t) => t.unref());
})();

const server: Server = app.listen(config.PORT, () => {
  logger.info({ port: config.PORT, ollamaHost: new URL(config.OLLAMA_URL).host, models: llm.models }, 'assistant-service listening');
});
// SSE responses can be long-lived; never cut them with the default request timeout.
server.requestTimeout = 0;
// Keep idle sockets longer than typical proxy keep-alive so the gateway never reuses a closed socket.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

let ollamaProbeRunning = false;
const probeOllama = async (): Promise<void> => {
  if (ollamaProbeRunning) return;
  ollamaProbeRunning = true;
  try {
    await llm.ping();
    if (ollamaAvailability === false) logger.info('Ollama health probe recovered');
    ollamaAvailability = true;
  } catch (err) {
    if (ollamaAvailability !== false) logger.warn({ errType: (err as Error).name }, 'Ollama health probe failed');
    ollamaAvailability = false;
  } finally {
    ollamaProbeRunning = false;
  }
};
void probeOllama();
const ollamaProbeInterval = setInterval(() => void probeOllama(), 15_000);
ollamaProbeInterval.unref();
background.push(ollamaProbeInterval);

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  const force = setTimeout(() => {
    logger.error('forced shutdown after timeout');
    process.exit(1);
  }, config.SHUTDOWN_TIMEOUT_MS);
  force.unref();

  await new Promise<void>((resolve) => server.close(() => resolve()));
  background.forEach(clearInterval);
  relay.stop();
  await relay.flush().catch(() => {});
  await Promise.allSettled([pg.end(), redis.quit(), rabbit.close(), stopTracing()]);
  logger.info('shutdown complete');
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (reason) =>
  logger.error({ errType: reason instanceof Error ? reason.name : typeof reason }, 'unhandled rejection'),
);
