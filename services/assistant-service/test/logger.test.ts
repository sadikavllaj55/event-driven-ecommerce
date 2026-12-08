import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createLogger } from '../src/observability/logger.ts';

test('redacts user identifiers, request payloads, and raw content but keeps trace IDs', async () => {
  const stream = new PassThrough();
  let output = '';
  stream.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  const logger = createLogger({ LOG_LEVEL: 'info', NODE_ENV: 'production', OTEL_SERVICE_NAME: 'test' }, stream);

  logger.info(
    {
      requestId: 'request-1',
      traceId: 'trace-1',
      conversationId: 'conversation-1',
      userId: 'private-user',
      message: 'private message',
      content: 'private content',
      email: 'private@example.com',
      phone: '+123456789',
      err: new Error('private error message'),
      req: { body: { message: 'private request body' }, headers: { authorization: 'Bearer secret' } },
    },
    'redaction test',
  );
  await new Promise<void>((resolve, reject) => logger.flush((err) => (err ? reject(err) : resolve())));

  const record = JSON.parse(output.trim()) as Record<string, unknown>;
  assert.equal(record.traceId, 'trace-1');
  assert.equal(record.conversationId, 'conversation-1');
  assert.equal(record.userId, '[redacted]');
  assert.equal(record.message, '[redacted]');
  assert.equal(record.content, '[redacted]');
  assert.equal(record.email, '[redacted]');
  assert.equal(record.phone, '[redacted]');
  assert.deepEqual(record.req, {
    body: '[redacted]',
    headers: { authorization: '[redacted]' },
  });
  assert.doesNotMatch(output, /private-user|private message|private content|private@example\.com|123456789|private error message|secret/);
});
