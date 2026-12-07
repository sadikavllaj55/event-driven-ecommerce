import type { Server } from 'node:http';
import { ConfigError, loadConfig, type Config } from './config.ts';
import { createLogger } from './observability/logger.ts';
import { startTracing } from './observability/tracing.ts';
import { createPgPool, pingPostgres } from './infra/postgres.ts';
import { createRedis, pingRedis } from './infra/redis.ts';
import { RabbitConnection } from './events/rabbitmq.ts';
import { LlmClient } from './llm/ollamaClient.ts';
import { createApp } from './api/server.ts';
import { Assistant } from './agent/assistant.ts';
import { DEFAULT_SETTINGS } from './agent/deps.ts';
import { ToolRegistry } from './agent/tools/registry.ts';
import { OutboxHandoffService } from './agent/handoff.ts';
import { HeuristicInputGuard } from './guardrails/inputGuard.ts';
import { RegexOutputFilter } from './guardrails/outputFilter.ts';
import { LlamaGuardModerator } from './guardrails/moderation.ts';
import { buildHostPool, buildKnowledgeBase, buildModelRouter } from './rag/factory.ts';
import { RedisEmbeddingCache } from './rag/embeddingCache.ts';
import { SemanticCache } from './cache/semanticCache.ts';
import { Semaphore } from './resilience/semaphore.ts';
import { withAdvisoryLock } from './resilience/advisoryLock.ts';
import { PROMPT_VERSION } from './agent/prompts.ts';
import { runMigrations } from './infra/migrations.ts';
import { ingestDirectory } from './rag/ingest.ts';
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

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  // Fail fast with a clear message; the logger isn't configured yet.
  console.error(err instanceof ConfigError ? err.message : err);
  process.exit(1);
}

const logger = createLogger(config);
const stopTracing = startTracing(config);

const pg = createPgPool(config.DATABASE_URL, logger);
const redis = createRedis(config.REDIS_URL, logger);
const rabbit = new RabbitConnection(config.RABBITMQ_URL, config.RABBITMQ_EXCHANGE, logger);
const llm = new LlmClient(config);
rabbit.start();

const ollamaHosts = buildHostPool(config);
const llmRouter = buildModelRouter(config, logger, ollamaHosts);
const kb = buildKnowledgeBase(config, pg, logger, llmRouter, ollamaHosts, new RedisEmbeddingCache(redis));

// Cached answers are invalidated by any prompt or knowledge-base change (namespace = prompt version + KB checksum).
let kbVersion = { at: 0, value: 'none' };
const semanticCache = new SemanticCache({
  redis,
  embedder: kb.embedder,
  namespace: async () => {
    if (Date.now() - kbVersion.at > 60_000) {
      const { rows } = await pg.query<{ v: string | null }>(`SELECT md5(string_agg(checksum, ',' ORDER BY slug)) AS v FROM kb_documents`);
      kbVersion = { at: Date.now(), value: (rows[0]?.v ?? 'none').slice(0, 12) };
    }
    return `${PROMPT_VERSION}:${kbVersion.value}`;
  },
});
const admission = new Semaphore({ name: 'chat', limit: config.CHAT_MAX_CONCURRENT, maxQueue: config.CHAT_MAX_QUEUE, maxWaitMs: config.CHAT_MAX_WAIT_MS });
const moderator = new LlamaGuardModerator(llmRouter);

const outbox = new Outbox(pg);
const relay = new OutboxRelay({ pool: pg, rabbit, logger });
outbox.onEnqueue(() => relay.nudge());
const handoffService = new OutboxHandoffService(outbox);
const marketplace = new MarketplaceClient({
  product: config.PRODUCT_SERVICE_URL,
  order: config.ORDER_SERVICE_URL,
  cart: config.CART_SERVICE_URL,
});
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
const tools = new ToolRegistry(
  createMarketplaceTools({
    client: marketplace,
    handoff: handoffService,
    categories,
    semantic: config.PRODUCT_SEMANTIC_SEARCH ? semanticProducts : undefined,
    orderFailureReason: async (orderId) =>
      (await pg.query<{ reason: string | null }>('SELECT reason FROM assistant_order_projection WHERE order_id = $1', [orderId])).rows[0]?.reason ?? null,
  }),
  config.AGENT_TOOL_TIMEOUT_MS,
  new RedisPendingActionStore(redis),
  new RedisToolRateLimiter(redis, config.AGENT_TOOL_RATE_LIMIT, config.AGENT_TOOL_RATE_WINDOW_SECONDS),
);

const assistant = new Assistant({
  llm: llmRouter,
  tools,
  retriever: kb.retriever,
  inputGuard: new HeuristicInputGuard(config.MAX_MESSAGE_CHARS, moderator),
  outputFilter: new RegexOutputFilter(moderator),
  handoff: handoffService,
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
  assistant,
  admission,
  actions: tools,
  memory: {
    conversations,
    factsFor: (userId) => userMemory.factsFor(userId),
    // Off the hot path: summarization and preference learning run after the response has ended.
    afterTurn: ({ userId, conversationId, userMessageId, message, log }) => {
      setImmediate(() => {
        void conversations.maybeSummarize(conversationId, summarize).catch((err: Error) => log.warn({ err: err.message }, 'summarization failed'));
        void userMemory.learn(userId, userMessageId, message, llmRouter).catch((err: Error) => log.warn({ err: err.message }, 'memory extraction failed'));
      });
    },
  },
  conversations: { pool: pg, conversations, memory: userMemory, outbox },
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
    logger.error({ err: (err as Error).message }, 'migrations failed; event processing and the knowledge base are disabled');
    return;
  }
  consumer.start();
  relay.start();
  background.push(
    setInterval(() => void Promise.all([consumer.purgeProcessed(), relay.purgePublished()]).catch(() => {}), 6 * 3_600_000),
    // Retention (ADR 0005).
    setInterval(
      () => void withAdvisoryLock(pg, 'assistant:retention', () => conversations.purgeExpired()).then((r) => r.ran && logger.info(r.result, 'retention purge')).catch((err: Error) => logger.error({ err: err.message }, 'retention purge failed')),
      24 * 3_600_000,
    ),
  );
  if (config.KB_INGEST_ON_START) {
    const locked = await withAdvisoryLock(pg, 'assistant:kb-ingest', reingestKnowledge).catch((err: Error) => {
      logger.error({ err: err.message }, 'knowledge ingestion failed');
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
        logger.warn({ err: err.message, retryInMs: delay }, 'product index reconciliation failed');
        setTimeout(() => reconcile(attempt + 1), delay).unref();
      });
    };
    reconcile();
    background.push(setInterval(() => reconcile(), config.PRODUCT_INDEX_RECONCILE_MS));
  }
  background.forEach((t) => t.unref());
})();

const server: Server = app.listen(config.PORT, () => {
  logger.info({ port: config.PORT, ollama: config.OLLAMA_URL, models: llm.models }, 'assistant-service listening');
});
// SSE responses can be long-lived; never cut them with the default request timeout.
server.requestTimeout = 0;
// Keep idle sockets longer than typical proxy keep-alive so the gateway never reuses a closed socket.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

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
process.on('unhandledRejection', (reason) => logger.error({ err: reason }, 'unhandled rejection'));
