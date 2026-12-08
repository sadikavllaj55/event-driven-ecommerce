import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { createApp } from '../src/api/server.ts';
import { defineTool, ToolRegistry } from '../src/agent/tools/registry.ts';
import type { AgentTool } from '../src/agent/tools/registry.ts';
import { logger } from './helpers/fakes.ts';

const secret = 'test-secret-that-is-long-enough-for-hmac';
let writeCalls = 0;
const tools: AgentTool[] = [
  defineTool({
    name: 'whoami',
    description: 'Return the authenticated user id for this test.',
    kind: 'read',
    schema: z.object({}),
    async execute(_args, ctx) {
      return { data: { userId: ctx.userId } };
    },
  }),
  defineTool({
    name: 'write_test',
    description: 'This write tool must not be exposed over MCP.',
    kind: 'write',
    schema: z.object({}),
    async execute() {
      writeCalls++;
      return { data: { changed: true } };
    },
  }),
];

const app = createApp({
  logger,
  checks: {},
  readyTimeoutMs: 100,
  isShuttingDown: () => false,
  mcp: {
    registry: new ToolRegistry(tools),
    tools,
    jwtSecret: secret,
    allowedHostnames: ['127.0.0.1'],
    allowedOrigins: [],
  },
});
const server = app.listen(0);
after(() => new Promise<void>((resolve) => server.close(() => resolve())));

const baseUrl = new Promise<string>((resolve) => {
  server.once('listening', () => {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    resolve(`http://127.0.0.1:${address.port}`);
  });
});

function token(userId: string): string {
  return jwt.sign({ sub: userId }, secret, { algorithm: 'HS256', expiresIn: '1h' });
}

async function postMcp(body: unknown, authorization?: string, userHeader?: string, origin?: string) {
  const headers: Record<string, string> = {
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
  };
  if (authorization) headers.authorization = authorization;
  if (userHeader) headers['x-user-id'] = userHeader;
  if (origin) headers.origin = origin;
  return fetch(`${await baseUrl}/assistant/mcp`, { method: 'POST', headers, body: JSON.stringify(body) });
}

async function readProtocolResponse(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    const data = text.split('\n').find((line) => line.startsWith('data:'));
    assert.ok(data, `expected SSE data frame, received: ${text}`);
    return JSON.parse(data.slice('data:'.length).trim()) as Record<string, unknown>;
  }
  return JSON.parse(text) as Record<string, unknown>;
}

test('MCP requires a signed bearer token and rejects a conflicting gateway identity', async () => {
  const missing = await postMcp({});
  assert.equal(missing.status, 401);

  const invalid = await postMcp({}, 'Bearer invalid-token');
  assert.equal(invalid.status, 401);

  const mismatched = await postMcp({}, `Bearer ${token('user-a')}`, 'user-b');
  assert.equal(mismatched.status, 403);

  const rejectedOrigin = await postMcp({}, `Bearer ${token('user-a')}`, 'user-a', 'https://untrusted.example');
  assert.equal(rejectedOrigin.status, 403);
});

test('MCP lists only read tools and executes them with the JWT subject', async () => {
  const authorization = `Bearer ${token('user-a')}`;
  const initialized = await postMcp(
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1.0.0' },
      },
    },
    authorization,
  );
  assert.equal(initialized.status, 200);
  const initializeResult = await readProtocolResponse(initialized);
  assert.ok(initializeResult.result);

  const headers = { 'MCP-Protocol-Version': '2025-11-25' };
  const listed = await fetch(`${await baseUrl}/assistant/mcp`, {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      authorization,
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  });
  assert.equal(listed.status, 200);
  const listResult = await readProtocolResponse(listed);
  const listedTools = (listResult.result as { tools: { name: string }[] }).tools.map(({ name }) => name);
  assert.deepEqual(listedTools, ['whoami']);

  const called = await fetch(`${await baseUrl}/assistant/mcp`, {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      authorization,
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'whoami', arguments: {} } }),
  });
  assert.equal(called.status, 200);
  const callResult = await readProtocolResponse(called);
  const content = (callResult.result as { content: { text: string }[] }).content;
  assert.deepEqual(JSON.parse(content[0].text), { userId: 'user-a' });

  const writeAttempt = await fetch(`${await baseUrl}/assistant/mcp`, {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      authorization,
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'write_test', arguments: {} } }),
  });
  assert.equal(writeAttempt.status, 200);
  const writeResult = await readProtocolResponse(writeAttempt);
  const toolResult = writeResult.result as { isError?: boolean } | undefined;
  assert.ok(writeResult.error || toolResult?.isError, 'unregistered write tools must be rejected');
  assert.equal(writeCalls, 0);
});
