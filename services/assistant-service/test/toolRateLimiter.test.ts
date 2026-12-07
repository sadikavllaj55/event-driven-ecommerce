import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import type { ToolCall } from '../src/llm/router.ts';
import { defineTool, ToolRegistry } from '../src/agent/tools/registry.ts';
import { logger } from './helpers/fakes.ts';

test('enforces a user tool budget before executing a registered tool', async () => {
  let executions = 0;
  const tool = defineTool({
    name: 'lookup',
    description: 'Read data',
    kind: 'read',
    schema: z.object({}),
    async execute() {
      executions++;
      return { data: { ok: true } };
    },
  });
  let uses = 0;
  const registry = new ToolRegistry([tool], 100, undefined, { consume: async () => ++uses === 1 });
  const call: ToolCall = { function: { name: 'lookup', arguments: {} } };
  const ctx = { userId: 'user-1', conversationId: 'conversation-1', signal: new AbortController().signal, log: logger };

  assert.equal((await registry.execute(call, ['lookup'], ctx)).ok, true);
  const limited = await registry.execute(call, ['lookup'], ctx);
  assert.equal(limited.ok, false);
  assert.match(limited.content, /rate limit reached/);
  assert.equal(executions, 1);
});
