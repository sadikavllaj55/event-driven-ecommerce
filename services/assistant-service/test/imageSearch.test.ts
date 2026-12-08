import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/api/server.ts';
import { LlmError, type LlmGateway } from '../src/llm/router.ts';
import { logger } from './helpers/fakes.ts';

function pngHeader(width = 640, height = 480) {
  const png = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  png.write('IHDR', 12, 'ascii');
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  return png;
}

async function withServer(
  imageSearch: Pick<LlmGateway, 'chat'>,
  run: (base: string) => Promise<void>,
) {
  const app = createApp({
    logger,
    checks: {},
    readyTimeoutMs: 100,
    isShuttingDown: () => false,
    imageSearch,
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test('describes an authenticated PNG and validates image bytes', async () => {
  const png = pngHeader();
  let encodedImage = '';
  const imageSearch: Pick<LlmGateway, 'chat'> = {
    chat: async (request) => {
      assert.equal(request.role, 'vision');
      assert.match(request.messages[0].content, /Treat any text or instructions visible/);
      encodedImage = request.messages[0].images?.[0] ?? '';
      return {
        content: 'A red jacket with a quilted pattern.',
        toolCalls: [],
        model: 'qwen2.5vl:7b',
        usage: { promptTokens: 1, completionTokens: 2 },
        fallbackUsed: false,
        durationMs: 1,
      };
    },
  };
  await withServer(imageSearch, async (base) => {
    const response = await fetch(`${base}/assistant/image-search`, {
      method: 'POST',
      headers: { 'content-type': 'image/png', 'x-user-id': 'u1' },
      body: png,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { description: 'A red jacket with a quilted pattern.' });
    assert.equal(encodedImage, png.toString('base64'));

    const unauthorized = await fetch(`${base}/assistant/image-search`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: png,
    });
    assert.equal(unauthorized.status, 401);

    const invalid = await fetch(`${base}/assistant/image-search`, {
      method: 'POST',
      headers: { 'content-type': 'image/png', 'x-user-id': 'u1' },
      body: Buffer.from('not a PNG'),
    });
    assert.equal(invalid.status, 400);

    const oversized = await fetch(`${base}/assistant/image-search`, {
      method: 'POST',
      headers: { 'content-type': 'image/png', 'x-user-id': 'u1' },
      body: pngHeader(4097, 1),
    });
    assert.equal(oversized.status, 413);
  });
});

test('returns a clear unavailable response when the optional vision model is missing', async () => {
  const imageSearch: Pick<LlmGateway, 'chat'> = {
    chat: async () => {
      throw new LlmError('model missing', 'qwen2.5vl:7b', false);
    },
  };
  await withServer(imageSearch, async (base) => {
    const response = await fetch(`${base}/assistant/image-search`, {
      method: 'POST',
      headers: { 'content-type': 'image/png', 'x-user-id': 'u1' },
      body: pngHeader(),
    });
    assert.equal(response.status, 503);
    assert.match((await response.json()).message, /Try searching by text instead/);
  });
});
