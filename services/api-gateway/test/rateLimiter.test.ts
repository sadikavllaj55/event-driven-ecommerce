import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createRateLimiter } from '../src/middleware/rateLimiter.ts';

test('limits each authenticated user independently and resets after the window', async () => {
  let now = 10_000;
  const app = express();
  app.get(
    '/assistant',
    createRateLimiter({ limit: 2, windowMs: 60_000, key: (req) => req.header('x-user-id'), now: () => now }),
    (_req, res) => res.sendStatus(204),
  );
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/assistant`;
  try {
    const request = (userId: string) => fetch(base, { headers: { 'x-user-id': userId } });
    assert.equal((await request('user-a')).status, 204);
    assert.equal((await request('user-a')).status, 204);
    const limited = await request('user-a');
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('retry-after'), '60');
    assert.equal((await request('user-b')).status, 204);

    now += 60_001;
    assert.equal((await request('user-a')).status, 204);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('does not allow requests without an authenticated identity', async () => {
  const app = express();
  app.get('/assistant', createRateLimiter({ limit: 20, windowMs: 60_000, key: () => undefined }), (_req, res) => res.sendStatus(204));
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/assistant`);
    assert.equal(response.status, 401);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
