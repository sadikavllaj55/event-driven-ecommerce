// Knowledge-base CLI: `npm run kb:ingest [-- --force] [-- --no-context]` and `npm run kb:eval`.
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { configSchema } from '../config.ts';
import { createLogger } from '../observability/logger.ts';
import { createPgPool } from '../infra/postgres.ts';
import { buildKnowledgeBase } from './factory.ts';
import { runMigrations } from '../infra/migrations.ts';
import { ingestDirectory } from './ingest.ts';
import { runEval } from './eval.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { force: { type: 'boolean', default: false }, 'no-context': { type: 'boolean', default: false } },
});
const command = positionals[0] ?? 'ingest';

// The CLI only needs Postgres + Ollama, not Redis/RabbitMQ.
const config = configSchema
  .extend({ REDIS_URL: z.string().default('redis://unused'), RABBITMQ_URL: z.string().default('amqp://unused') })
  .parse({ NODE_ENV: 'development', LOG_LEVEL: 'info', ...process.env });
const logger = createLogger({ ...config, NODE_ENV: 'production' });
const pool = createPgPool(config.DATABASE_URL, logger);

try {
  await runMigrations(pool);
  const kb = buildKnowledgeBase(config, pool, logger);
  if (command === 'ingest') {
    const report = await ingestDirectory(config.KNOWLEDGE_DIR, { pool, embedder: kb.embedder, llm: values['no-context'] ? undefined : kb.llm, logger }, { force: values.force });
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.failed.length ? 1 : 0;
  } else if (command === 'eval') {
    process.exitCode = (await runEval(kb.retriever)) ? 0 : 1;
  } else {
    console.error(`unknown command: ${command} (use ingest | eval)`);
    process.exitCode = 2;
  }
} finally {
  await pool.end();
}
