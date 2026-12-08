import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { configSchema } from '../config.ts';
import { createLogger } from '../observability/logger.ts';
import { buildAnswerEvalRouter } from '../rag/factory.ts';
import { evaluateAnswerSamples, parseAnswerEvalJsonl } from './answerMetrics.ts';

const { values } = parseArgs({ options: { input: { type: 'string' } }, strict: true });
if (!values.input) throw new Error('usage: npm run answers:eval -- --input <samples.jsonl>');

const config = configSchema
  .extend({
    DATABASE_URL: z.string().default('postgres://unused'),
    REDIS_URL: z.string().default('redis://unused'),
    RABBITMQ_URL: z.string().default('amqp://unused'),
  })
  .parse({ NODE_ENV: 'development', LOG_LEVEL: 'warn', ...process.env });
const logger = createLogger({ ...config, NODE_ENV: 'production' });
const samples = parseAnswerEvalJsonl(await readFile(resolve(values.input), 'utf8'));
const report = await evaluateAnswerSamples(buildAnswerEvalRouter(config, logger), samples);
console.log(JSON.stringify(report, null, 2));
