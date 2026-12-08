import { z } from 'zod';

const duration = z.coerce.number().int().positive();

export const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8086),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  OLLAMA_URL: z.url().default('http://localhost:11434'),
  // Several Ollama nodes (comma-separated) for least-loaded routing; defaults to OLLAMA_URL.
  OLLAMA_URLS: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').map((u) => u.trim()).filter(Boolean) : undefined)),
  // Matches OLLAMA_NUM_PARALLEL: concurrent generations per node (router tasks get twice as many).
  OLLAMA_PARALLEL_PER_HOST: z.coerce.number().int().min(1).max(32).default(2),

  // Admission control: concurrent chats per replica, waiting chats, max wait. Beyond the queue → 429.
  // Defaults sized for one 16 GB dev node (~6–12 uncached chats/min, ADR 0006); raise on GPU hosts.
  CHAT_MAX_CONCURRENT: z.coerce.number().int().min(1).default(4),
  CHAT_MAX_QUEUE: z.coerce.number().int().min(0).default(8),
  CHAT_MAX_WAIT_MS: duration.default(45_000),
  SEMANTIC_CACHE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  OLLAMA_TIMEOUT_MS: duration.default(120_000),
  ASSISTANT_MODEL_AGENT: z.string().min(1).default('qwen3:8b'),
  ASSISTANT_MODEL_CUSTOM: z.string().min(1).default('marketplace-assistant'),
  // Optional next model in the agent chain (used on timeout/overload/missing model).
  ASSISTANT_MODEL_AGENT_FALLBACK: z.string().optional().transform((v) => v?.trim() || undefined),
  ASSISTANT_MODEL_AGENT_LARGE: z.string().min(1).default('qwen3:14b'),
  ONLINE_EVAL_SAMPLE_RATE: z.coerce.number().min(0).max(0.1).default(0.01),
  ASSISTANT_MODEL_ROUTER: z.string().min(1).default('qwen3:1.7b'),
  ASSISTANT_MODEL_EMBED: z.string().min(1).default('bge-m3'),
  ASSISTANT_MODEL_VISION: z.string().min(1).default('qwen2.5vl:7b'),
  ASSISTANT_MODEL_SAFETY: z.string().min(1).default('llama-guard3:1b'),

  LLM_ROUTER_TIMEOUT_MS: duration.default(30_000),
  LLM_AGENT_FIRST_TOKEN_TIMEOUT_MS: duration.default(45_000),
  LLM_AGENT_TIMEOUT_MS: duration.default(120_000),

  AGENT_MAX_TOOL_ITERATIONS: z.coerce.number().int().min(1).max(10).default(5),
  AGENT_MAX_PARALLEL_TOOLS: z.coerce.number().int().min(1).max(8).default(3),
  AGENT_TOOL_TIMEOUT_MS: duration.default(8_000),
  AGENT_TOOL_RATE_LIMIT: z.coerce.number().int().min(1).default(60),
  AGENT_TOOL_RATE_WINDOW_SECONDS: z.coerce.number().int().min(1).default(60),
  AGENT_HISTORY_TURNS: z.coerce.number().int().min(0).max(50).default(10),
  AGENT_MIN_INTENT_CONFIDENCE: z.coerce.number().min(0).max(1).default(0.55),
  AGENT_VERIFY_GROUNDING: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  AGENT_VERIFY_ROLE: z.enum(['agent', 'router']).default('agent'),
  MAX_MESSAGE_CHARS: z.coerce.number().int().min(100).max(10_000).default(2_000),

  // Knowledge base (Phase 5)
  KNOWLEDGE_DIR: z.string().default(new URL('../knowledge', import.meta.url).pathname),
  KB_INGEST_ON_START: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  // Cross-encoder (text-embeddings-inference /rerank). Without it, the LLM reranker is used.
  RERANKER_URL: z.url().optional(),
  KB_RERANKER: z.enum(['auto', 'tei', 'llm', 'none']).default('auto'),
  KB_RERANK_ROLE: z.enum(['router', 'agent']).default('router'),
  KB_MIN_RELEVANCE: z.coerce.number().min(0).max(1).default(0.6),

  // Event-driven product index (Phase 6): full reconciliation interval (0 disables), semantic fusion in search.
  PRODUCT_INDEX_RECONCILE_MS: z.coerce.number().int().min(0).default(6 * 3_600_000),
  PRODUCT_SEMANTIC_SEARCH: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),

  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres:// URL'),
  REDIS_URL: z.string().regex(/^rediss?:\/\//, 'must be a redis:// URL'),
  RABBITMQ_URL: z.string().regex(/^amqps?:\/\//, 'must be an amqp:// URL'),
  // Shared topic exchange used by all services (see notification-service/src/rabbitmq.ts).
  RABBITMQ_EXCHANGE: z.string().min(1).default('orders'),

  PRODUCT_SERVICE_URL: z.url().default('http://localhost:8083'),
  ORDER_SERVICE_URL: z.url().default('http://localhost:8081'),
  CART_SERVICE_URL: z.url().default('http://localhost:8084'),
  USER_SERVICE_URL: z.url().default('http://localhost:8082'),
  MCP_JWT_SECRET: z.preprocess((value) => (typeof value === 'string' && !value.trim() ? undefined : value), z.string().min(1).optional()),
  MCP_ALLOWED_HOSTS: z.string().default('assistant-service,localhost,127.0.0.1').transform((value) => value.split(',').map((host) => host.trim().toLowerCase()).filter(Boolean)),
  MCP_ALLOWED_ORIGINS: z.string().default('').transform((value) => value.split(',').map((origin) => origin.trim()).filter(Boolean)),

  READY_CHECK_TIMEOUT_MS: duration.default(2_000),
  SHUTDOWN_TIMEOUT_MS: duration.default(10_000),

  OTEL_SERVICE_NAME: z.string().default('assistant-service'),
  // Tracing is enabled only when an OTLP endpoint is configured.
  OTEL_EXPORTER_OTLP_ENDPOINT: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.url().optional(),
  ),
  LANGFUSE_BASE_URL: z.preprocess((value) => (value === '' ? undefined : value), z.url().optional()),
  LANGFUSE_PUBLIC_KEY: z.preprocess((value) => (value === '' ? undefined : value), z.string().min(1).optional()),
  LANGFUSE_SECRET_KEY: z.preprocess((value) => (value === '' ? undefined : value), z.string().min(1).optional()),
}).superRefine((config, ctx) => {
  const hasPublicKey = Boolean(config.LANGFUSE_PUBLIC_KEY);
  const hasSecretKey = Boolean(config.LANGFUSE_SECRET_KEY);
  if (hasPublicKey !== hasSecretKey) {
    ctx.addIssue({
      code: 'custom',
      path: [hasPublicKey ? 'LANGFUSE_SECRET_KEY' : 'LANGFUSE_PUBLIC_KEY'],
      message: 'Both Langfuse project keys must be set together.',
    });
  }
  if ((hasPublicKey || hasSecretKey) && !config.LANGFUSE_BASE_URL) {
    ctx.addIssue({
      code: 'custom',
      path: ['LANGFUSE_BASE_URL'],
      message: 'Required when Langfuse project keys are set.',
    });
  }
  if ((hasPublicKey || hasSecretKey) && !config.OTEL_EXPORTER_OTLP_ENDPOINT) {
    ctx.addIssue({
      code: 'custom',
      path: ['OTEL_EXPORTER_OTLP_ENDPOINT'],
      message: 'Required to link Langfuse feedback to assistant traces.',
    });
  }
});

export type Config = z.infer<typeof configSchema>;

export class ConfigError extends Error {}

/** Parses and validates env at boot; throws a readable error listing every invalid variable. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = configSchema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new ConfigError(`Invalid configuration:\n${issues}`);
  }
  return Object.freeze(result.data);
}
