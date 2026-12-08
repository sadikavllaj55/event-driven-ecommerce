import { randomUUID } from 'node:crypto';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { McpServer } from '@modelcontextprotocol/server';
import type { Request, Response, Router } from 'express';
import { Router as createRouter } from 'express';
import jwt from 'jsonwebtoken';
import type { ToolCall } from '../../llm/router.ts';
import type { AgentTool, ToolRegistry } from '../../agent/tools/registry.ts';

export interface McpRouterDeps {
  registry: Pick<ToolRegistry, 'execute'>;
  tools: AgentTool[];
  jwtSecret: string;
  allowedHostnames: string[];
  allowedOrigins: string[];
}

function unauthorized(res: Response): null {
  res.setHeader('WWW-Authenticate', 'Bearer').status(401).json({ error: 'valid bearer token required' });
  return null;
}

function authenticate(req: Request, res: Response, secret: string): string | null {
  const match = req.header('authorization')?.match(/^Bearer\s+(\S+)$/i);
  if (!match) return unauthorized(res);

  let payload: string | jwt.JwtPayload;
  try {
    payload = jwt.verify(match[1], secret, { algorithms: ['HS256'] });
  } catch {
    return unauthorized(res);
  }
  if (typeof payload === 'string' || typeof payload.sub !== 'string' || !payload.sub) return unauthorized(res);
  if (req.ctx.userId && req.ctx.userId !== payload.sub) {
    res.status(403).json({ error: 'authenticated user does not match gateway identity' });
    return null;
  }
  req.ctx.userId = payload.sub;
  return payload.sub;
}

function validateHostAndOrigin(req: Request, res: Response, deps: McpRouterDeps): boolean {
  const host = req.header('host');
  let hostname: string;
  try {
    hostname = new URL(`http://${host ?? ''}`).hostname.toLowerCase();
  } catch {
    res.status(403).json({ error: 'invalid Host header' });
    return false;
  }
  if (!deps.allowedHostnames.includes(hostname)) {
    res.status(403).json({ error: 'Host header is not allowed' });
    return false;
  }
  const origin = req.header('origin');
  if (origin && !deps.allowedOrigins.includes(origin)) {
    res.status(403).json({ error: 'Origin is not allowed' });
    return false;
  }
  return true;
}

function toolCall(name: string, args: Record<string, unknown>): ToolCall {
  return { function: { name, arguments: args } };
}

export function mcpRouter(deps: McpRouterDeps): Router {
  const router = createRouter();
  const readTools = deps.tools.filter((tool) => tool.kind === 'read');
  const allowedTools = readTools.map((tool) => tool.name);

  router.all('/assistant/mcp', async (req, res, next) => {
    if (!validateHostAndOrigin(req, res, deps)) return;
    const userId = authenticate(req, res, deps.jwtSecret);
    if (!userId) return;

    const server = new McpServer({ name: 'event-driven-ecommerce-assistant', version: '1.0.0' });
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort(new Error('MCP client disconnected'));
    });

    for (const tool of readTools) {
      server.registerTool(
        tool.name,
        { description: tool.description, inputSchema: tool.schema },
        async (args) => {
          const execution = await deps.registry.execute(toolCall(tool.name, args), allowedTools, {
            userId,
            conversationId: randomUUID(),
            signal: controller.signal,
            log: req.ctx.log,
          });
          return {
            content: [{ type: 'text', text: execution.content }],
            isError: !execution.ok,
            ...(execution.card ? { structuredContent: { card: execution.card } } : {}),
          };
        },
      );
    }

    const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      next(err);
    } finally {
      await server.close();
    }
  });

  return router;
}
