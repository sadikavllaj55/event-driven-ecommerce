import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConfigError, loadConfig } from '../src/config.ts';

const valid = {
  DATABASE_URL: 'postgres://postgres:postgres@localhost:5433/ecommerce',
  REDIS_URL: 'redis://localhost:6379',
  RABBITMQ_URL: 'amqp://guest:guest@localhost:5672/',
};

test('applies defaults and coerces numbers', () => {
  const config = loadConfig({ ...valid, PORT: '9000' });
  assert.equal(config.PORT, 9000);
  assert.equal(config.OLLAMA_URL, 'http://localhost:11434');
  assert.equal(config.ASSISTANT_MODEL_AGENT, 'qwen3:8b');
  assert.equal(config.ASSISTANT_MODEL_AGENT_LARGE, 'qwen3:14b');
  assert.equal(config.ONLINE_EVAL_SAMPLE_RATE, 0.01);
  assert.ok(Object.isFrozen(config));
});

test('bounds the production online-evaluation sample rate', () => {
  assert.equal(loadConfig({ ...valid, ONLINE_EVAL_SAMPLE_RATE: '0' }).ONLINE_EVAL_SAMPLE_RATE, 0);
  assert.throws(() => loadConfig({ ...valid, ONLINE_EVAL_SAMPLE_RATE: '0.11' }), ConfigError);
});

test('treats an empty OTLP endpoint as tracing disabled', () => {
  const config = loadConfig({ ...valid, OTEL_EXPORTER_OTLP_ENDPOINT: '' });
  assert.equal(config.OTEL_EXPORTER_OTLP_ENDPOINT, undefined);
});

test('requires complete Langfuse configuration when project keys are provided', () => {
  assert.throws(
    () => loadConfig({ ...valid, LANGFUSE_PUBLIC_KEY: 'pk-lf-test' }),
    (err: unknown) => err instanceof ConfigError && /LANGFUSE_SECRET_KEY/.test(err.message),
  );
});

test('fails fast listing every invalid variable', () => {
  assert.throws(
    () => loadConfig({ REDIS_URL: 'http://nope', PORT: '70000' }),
    (err: unknown) => {
      assert.ok(err instanceof ConfigError);
      for (const key of ['DATABASE_URL', 'REDIS_URL', 'RABBITMQ_URL', 'PORT']) {
        assert.match(err.message, new RegExp(`- ${key}:`));
      }
      return true;
    },
  );
});
