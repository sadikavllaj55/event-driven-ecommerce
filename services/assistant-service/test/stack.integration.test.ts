import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import amqp from 'amqplib';
import pg from 'pg';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { createRedis, pingRedis } from '../src/infra/redis.ts';
import { runMigrations } from '../src/infra/migrations.ts';
import { ConversationStore, RedisShortTermCache } from '../src/memory/conversationStore.ts';
import { RabbitConnection } from '../src/events/rabbitmq.ts';
import { ModelRouter } from '../src/llm/router.ts';
import { logger } from './helpers/fakes.ts';

const enabled = process.env.RUN_TESTCONTAINERS === '1';
const containers: StartedTestContainer[] = [];
let pool: pg.Pool | undefined;
let redis: ReturnType<typeof createRedis> | undefined;
let rabbit: RabbitConnection | undefined;
let consumerConnection: amqp.ChannelModel | undefined;
let consumerChannel: amqp.Channel | undefined;
let ollamaUrl: string;

async function start(container: GenericContainer): Promise<StartedTestContainer> {
  const started = await container.start();
  containers.push(started);
  return started;
}

async function waitFor(check: () => boolean, label: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function pullOllamaModel(url: string): Promise<void> {
  const response = await fetch(`${url}/api/pull`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'qwen3:0.6b', stream: false }),
    signal: AbortSignal.timeout(900_000),
  });
  if (!response.ok) throw new Error(`Ollama model pull failed (${response.status}): ${await response.text()}`);
  await response.json();
}

before(async () => {
  if (!enabled) return;

  const postgres = await start(
    new GenericContainer('pgvector/pgvector:pg16-trixie')
      .withEnvironment({ POSTGRES_DB: 'assistant_test', POSTGRES_USER: 'assistant', POSTGRES_PASSWORD: 'assistant' })
      .withExposedPorts(5432)
      .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
      .withStartupTimeout(120_000),
  );
  pool = new pg.Pool({
    connectionString: `postgresql://assistant:assistant@${postgres.getHost()}:${postgres.getMappedPort(5432)}/assistant_test`,
  });
  await runMigrations(pool);

  const redisContainer = await start(
    new GenericContainer('redis:7-alpine')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
      .withStartupTimeout(120_000),
  );
  redis = createRedis(`redis://${redisContainer.getHost()}:${redisContainer.getMappedPort(6379)}`, logger);
  await waitFor(() => redis?.status === 'ready', 'Redis connection');
  await pingRedis(redis);

  const rabbitContainer = await start(
    new GenericContainer('rabbitmq:3-management')
      .withEnvironment({ RABBITMQ_DEFAULT_USER: 'assistant', RABBITMQ_DEFAULT_PASS: 'assistant' })
      .withExposedPorts(5672)
      .withWaitStrategy(Wait.forLogMessage(/Server startup complete/))
      .withStartupTimeout(120_000),
  );
  const rabbitUrl = `amqp://assistant:assistant@${rabbitContainer.getHost()}:${rabbitContainer.getMappedPort(5672)}/`;
  rabbit = new RabbitConnection(rabbitUrl, 'assistant.integration', logger);
  consumerConnection = await amqp.connect(rabbitUrl);
  consumerChannel = await consumerConnection.createChannel();
  await consumerChannel.assertExchange('assistant.integration', 'topic', { durable: true });

  const ollama = await start(
    new GenericContainer('ollama/ollama:latest')
      .withExposedPorts(11434)
      .withWaitStrategy(Wait.forHttp('/api/tags', 11434).forStatusCode(200))
      .withStartupTimeout(180_000),
  );
  ollamaUrl = `http://${ollama.getHost()}:${ollama.getMappedPort(11434)}`;
  await pullOllamaModel(ollamaUrl);
});

after(async () => {
  await rabbit?.close();
  await consumerChannel?.close();
  await consumerConnection?.close();
  redis?.disconnect();
  await pool?.end();
  await Promise.all(containers.reverse().map((container) => container.stop()));
});

test(
  'integrates pgvector, Redis conversation cache, RabbitMQ publishing, and a local Ollama model',
  { skip: !enabled && 'run with npm run test:integration', timeout: 900_000 },
  async () => {
    assert.ok(pool && redis && rabbit);
    const extension = await pool.query<{ extname: string }>("SELECT extname FROM pg_extension WHERE extname = 'vector'");
    assert.equal(extension.rows[0]?.extname, 'vector');
    const distance = await pool.query<{ distance: number }>("SELECT '[1,0]'::vector <=> '[1,0]'::vector AS distance");
    assert.equal(Number(distance.rows[0].distance), 0);

    const userId = randomUUID();
    const store = new ConversationStore({ pool, cache: new RedisShortTermCache(redis) });
    const context = await store.open(userId);
    await store.saveTurn(userId, context, 'Hello', {
      messageId: randomUUID(),
      answer: 'Hi there.',
      intent: 'chitchat',
      finishReason: 'answered',
      toolCalls: [],
      citations: [],
      cards: [],
      models: ['qwen3:0.6b'],
      promptVersion: 'integration',
      latencyMs: 1,
      tokensIn: 1,
      tokensOut: 1,
    });
    const cached = await new RedisShortTermCache(redis).get(context.conversationId);
    assert.deepEqual(cached?.turns.map((turn) => turn.content), ['Hello', 'Hi there.']);

    const queue = await consumerChannel!.assertQueue('', { exclusive: true, autoDelete: true });
    const routingKey = 'assistant.integration.test';
    await consumerChannel!.bindQueue(queue.queue, 'assistant.integration', routingKey);
    const received = new Promise<unknown>((resolve) => {
      void consumerChannel!.consume(queue.queue, (message) => {
        if (message) resolve(JSON.parse(message.content.toString()));
      }, { noAck: true });
    });
    rabbit.start();
    await waitFor(() => rabbit!.isConnected, 'RabbitMQ connection');
    const payload = { testId: randomUUID() };
    await rabbit.publish(routingKey, payload);
    assert.deepEqual(await received, payload);

    const roles = {
      agent: { models: ['qwen3:0.6b'], firstTokenTimeoutMs: 120_000, totalTimeoutMs: 180_000 },
      router: { models: ['qwen3:0.6b'], firstTokenTimeoutMs: 120_000, totalTimeoutMs: 180_000 },
      safety: { models: ['qwen3:0.6b'], firstTokenTimeoutMs: 120_000, totalTimeoutMs: 180_000 },
    };
    const tokens: string[] = [];
    const result = await new ModelRouter({ host: ollamaUrl, roles, logger }).chat({
      role: 'agent',
      task: 'integration',
      messages: [{ role: 'user', content: 'Reply with a short greeting.' }],
      options: { num_predict: 32, temperature: 0 },
      onToken: (token) => tokens.push(token),
    });
    assert.equal(result.model, 'qwen3:0.6b');
    assert.ok(result.content.trim().length > 0);
    assert.equal(tokens.join(''), result.content);
  },
);
