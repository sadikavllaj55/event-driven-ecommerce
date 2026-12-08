import type pg from 'pg';
import type { Config } from '../config.ts';
import type { Logger } from '../observability/logger.ts';
import { ModelRouter } from '../llm/router.ts';
import { OllamaHostPool } from '../llm/hostPool.ts';
import type { EmbeddingCache } from './embeddingCache.ts';
import { OllamaEmbedder } from './embedder.ts';
import { HybridRetriever } from './hybridRetriever.ts';
import { LlmReranker, TeiReranker } from './reranker.ts';

/** LLM router with the same model chains as the service (shared by the service and the CLI). */
export function buildHostPool(config: Config): OllamaHostPool {
  return new OllamaHostPool(config.OLLAMA_URLS ?? [config.OLLAMA_URL]);
}

export function buildModelRouter(
  config: Config,
  logger: Logger,
  pool: OllamaHostPool = buildHostPool(config),
  agentModels?: string[],
): ModelRouter {
  const parallel = config.OLLAMA_PARALLEL_PER_HOST * pool.size;
  return new ModelRouter({
    host: pool,
    logger,
    roles: {
      agent: {
        models: agentModels ?? [config.ASSISTANT_MODEL_CUSTOM, ...(config.ASSISTANT_MODEL_AGENT_FALLBACK ? [config.ASSISTANT_MODEL_AGENT_FALLBACK] : [])],
        firstTokenTimeoutMs: config.LLM_AGENT_FIRST_TOKEN_TIMEOUT_MS,
        totalTimeoutMs: config.LLM_AGENT_TIMEOUT_MS,
        concurrency: agentModels ? 1 : parallel,
      },
      // Router tasks fall back to the agent model if the small model is missing or overloaded.
      router: {
        models: [...new Set([config.ASSISTANT_MODEL_ROUTER, config.ASSISTANT_MODEL_CUSTOM])],
        firstTokenTimeoutMs: config.LLM_ROUTER_TIMEOUT_MS,
        totalTimeoutMs: config.LLM_ROUTER_TIMEOUT_MS,
        concurrency: parallel * 2,
      },
      safety: {
        models: [config.ASSISTANT_MODEL_SAFETY],
        firstTokenTimeoutMs: config.LLM_ROUTER_TIMEOUT_MS,
        totalTimeoutMs: config.LLM_ROUTER_TIMEOUT_MS,
        concurrency: parallel * 2,
      },
      vision: {
        models: [config.ASSISTANT_MODEL_VISION],
        firstTokenTimeoutMs: config.LLM_AGENT_FIRST_TOKEN_TIMEOUT_MS,
        totalTimeoutMs: config.LLM_AGENT_TIMEOUT_MS,
        concurrency: pool.size,
        maxQueue: 4,
        maxWaitMs: config.CHAT_MAX_WAIT_MS,
      },
    },
  });
}

/** Uses the optional larger local model for offline quality judgments without falling back to the serving model. */
export function buildAnswerEvalRouter(config: Config, logger: Logger, pool: OllamaHostPool = buildHostPool(config)): ModelRouter {
  return buildModelRouter(config, logger, pool, [config.ASSISTANT_MODEL_AGENT_LARGE]);
}

export function buildKnowledgeBase(
  config: Config,
  pool: pg.Pool,
  logger: Logger,
  llm: ModelRouter = buildModelRouter(config, logger),
  hosts: OllamaHostPool | string = config.OLLAMA_URL,
  embeddingCache?: EmbeddingCache,
) {
  const embedder = new OllamaEmbedder({ host: hosts, model: config.ASSISTANT_MODEL_EMBED, cache: embeddingCache });
  // auto: cross-encoder when configured, otherwise none. The LLM reranker is opt-in: in `kb:eval` the
  // 1.7B router lowered hit@5 from 0.88 to 0.38 and the 8B agent added ~10 s per query (ADR 0002 amendment).
  const kind = config.KB_RERANKER === 'auto' ? (config.RERANKER_URL ? 'tei' : 'none') : config.KB_RERANKER;
  const reranker =
    kind === 'tei' && config.RERANKER_URL ? new TeiReranker(config.RERANKER_URL) : kind === 'llm' ? new LlmReranker(llm, config.KB_RERANK_ROLE) : undefined;
  const retriever = new HybridRetriever({ pool, embedder, reranker, logger, minRelevance: config.KB_MIN_RELEVANCE });
  return { llm, embedder, reranker, retriever };
}
