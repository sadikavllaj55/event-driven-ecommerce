import { z } from 'zod';
import type { Tool, ToolCall } from '../../llm/router.ts';
import type { Logger } from '../../observability/logger.ts';
import { withTimeout, TimeoutError } from '../../infra/timeout.ts';
import { withSpan } from '../../observability/tracing.ts';
import type { Card } from '../types.ts';
import type { PendingActionStore } from './pendingActions.ts';
import type { ToolRateLimiter } from './rateLimiter.ts';

export interface ToolContext {
  /** From the verified JWT via the gateway. Tools must use this, never an id from model arguments. */
  userId: string;
  conversationId: string;
  /** Aborted on client disconnect or when the tool's timeout elapses. */
  signal: AbortSignal;
  log: Logger;
}

export interface ToolOutput {
  data: unknown;
  card?: Card;
}

export interface AgentTool<S extends z.ZodObject = z.ZodObject> {
  name: string;
  description: string;
  schema: S;
  /** Write tools never execute directly; they produce a confirmation card (docs/assistant/scope.md). */
  kind: 'read' | 'write';
  timeoutMs?: number;
  execute(args: z.infer<S>, ctx: ToolContext): Promise<ToolOutput>;
  /** Write tools: validate the args and describe the action for the confirmation card. */
  describe?(args: z.infer<S>, ctx: ToolContext): Promise<string>;
}

export class ToolInputError extends Error {}

export interface ConfirmResult {
  ok: boolean;
  status: 'executed' | 'not_found' | 'failed';
  message: string;
  data?: unknown;
}

export interface ToolExecution {
  ok: boolean;
  /** Content returned to the model as the tool message. */
  content: string;
  card?: Card;
}

const MAX_RESULT_CHARS = 6_000;

export function defineTool<S extends z.ZodObject>(tool: AgentTool<S>): AgentTool {
  return tool as unknown as AgentTool;
}

export class ToolRegistry {
  readonly #tools = new Map<string, AgentTool>();
  readonly defaultTimeoutMs: number;
  readonly #pending: PendingActionStore | undefined;
  readonly #rateLimiter: ToolRateLimiter | undefined;

  constructor(tools: AgentTool[] = [], defaultTimeoutMs = 8_000, pending?: PendingActionStore, rateLimiter?: ToolRateLimiter) {
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.#pending = pending;
    this.#rateLimiter = rateLimiter;
    for (const t of tools) this.register(t);
  }

  register(tool: AgentTool): void {
    if (this.#tools.has(tool.name)) throw new Error(`duplicate tool: ${tool.name}`);
    this.#tools.set(tool.name, tool);
  }

  /** Ollama tool definitions for the allowed names that are actually registered. */
  definitions(allowed: readonly string[]): Tool[] {
    return allowed
      .map((name) => this.#tools.get(name))
      .filter((t): t is AgentTool => t !== undefined)
      .map((t) => {
        const { $schema: _ignored, ...parameters } = z.toJSONSchema(t.schema) as Record<string, unknown>;
        return { type: 'function', function: { name: t.name, description: t.description, parameters: parameters as Tool['function']['parameters'] } };
      });
  }

  async execute(call: ToolCall, allowed: readonly string[], ctx: ToolContext): Promise<ToolExecution> {
    const name = call.function.name;
    const tool = this.#tools.get(name);
    if (!tool || !allowed.includes(name)) {
      ctx.log.warn({ tool: name }, 'model requested a tool that is not allowed');
      return { ok: false, content: JSON.stringify({ error: `Tool "${name}" is not available.` }) };
    }
    const parsed = tool.schema.safeParse(call.function.arguments ?? {});
    if (!parsed.success) {
      // Returned to the model so it can correct its arguments.
      return { ok: false, content: JSON.stringify({ error: 'Invalid arguments', issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) }) };
    }
    if (this.#rateLimiter && !(await this.#rateLimiter.consume(ctx.userId))) {
      ctx.log.warn({ tool: name }, 'per-user tool rate limit exceeded');
      return { ok: false, content: JSON.stringify({ error: 'Tool rate limit reached. Please try again later.' }) };
    }
    if (tool.kind === 'write') return this.#propose(tool, parsed.data, ctx);
    try {
      const output = await this.#run(tool, ctx, (c) => tool.execute(parsed.data, c), 'execute');
      const content = JSON.stringify(output.data);
      return {
        ok: true,
        content: content.length > MAX_RESULT_CHARS ? `${content.slice(0, MAX_RESULT_CHARS)}…(truncated)` : content,
        card: output.card,
      };
    } catch (err) {
      return { ok: false, content: JSON.stringify({ error: this.#errorMessage(name, err, ctx) }) };
    }
  }

  /** Executes a confirmed write action (called from the confirm endpoint, never by the model). */
  async confirm(actionId: string, ctx: Omit<ToolContext, 'conversationId'>): Promise<ConfirmResult> {
    if (this.#rateLimiter && !(await this.#rateLimiter.consume(ctx.userId))) {
      ctx.log.warn({ tool: 'confirm_action' }, 'per-user tool rate limit exceeded');
      return { ok: false, status: 'failed', message: 'Too many assistant actions. Please try again later.' };
    }
    const action = await this.#pending?.consume(actionId, ctx.userId);
    if (!action) return { ok: false, status: 'not_found', message: 'This action has expired or was already handled.' };
    const tool = this.#tools.get(action.tool);
    const parsed = tool?.schema.safeParse(action.args);
    if (!tool || tool.kind !== 'write' || !parsed?.success) return { ok: false, status: 'failed', message: 'This action is no longer available.' };
    const audit = {
      conversationId: action.conversationId,
      tool: action.tool,
      actionId,
    };
    const started = performance.now();
    try {
      const output = await this.#run(tool, { ...ctx, conversationId: action.conversationId }, (c) => tool.execute(parsed.data, c), 'confirm');
      ctx.log.info({ ...audit, status: 'executed', durationMs: Math.round(performance.now() - started) }, 'confirmed assistant tool action');
      return { ok: true, status: 'executed', message: action.label, data: output.data };
    } catch (err) {
      ctx.log.warn({ ...audit, status: 'failed', durationMs: Math.round(performance.now() - started) }, 'confirmed assistant tool action failed');
      return { ok: false, status: 'failed', message: this.#errorMessage(action.tool, err, { ...ctx, conversationId: action.conversationId }) };
    }
  }

  async #propose(tool: AgentTool, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolExecution> {
    if (!this.#pending) return { ok: false, content: JSON.stringify({ error: 'Actions are not available right now.' }) };
    try {
      const label = tool.describe ? await this.#run(tool, ctx, (c) => tool.describe!(args, c), 'describe') : tool.description;
      const action = await this.#pending.create({ userId: ctx.userId, conversationId: ctx.conversationId, tool: tool.name, args, label });
      return {
        ok: true,
        content: JSON.stringify({
          status: 'awaiting_user_confirmation',
          action: label,
          instruction: 'NOT done yet. Tell the user to tap Confirm on the card below to do it. Never say it was done.',
        }),
        card: { type: 'confirmation', data: { actionId: action.id, tool: tool.name, label, expiresAt: action.expiresAt } },
      };
    } catch (err) {
      return { ok: false, content: JSON.stringify({ error: this.#errorMessage(tool.name, err, ctx) }) };
    }
  }

  /** Runs with a per-call signal so a timeout also aborts the underlying HTTP request. */
  #run<T>(
    tool: AgentTool,
    ctx: ToolContext,
    fn: (ctx: ToolContext) => Promise<T>,
    operation: 'execute' | 'confirm' | 'describe',
  ): Promise<T> {
    const timeoutMs = tool.timeoutMs ?? this.defaultTimeoutMs;
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)]);
    return withSpan(
      `assistant.tool.${operation}`,
      {
        'assistant.tool.name': tool.name,
        'assistant.tool.kind': tool.kind,
        'langfuse.observation.type': 'tool',
      },
      () => withTimeout(fn({ ...ctx, signal }), timeoutMs, `tool ${tool.name}`),
    );
  }

  #errorMessage(name: string, err: unknown, ctx: ToolContext): string {
    if (err instanceof ToolInputError) return err.message;
    ctx.log.warn({ tool: name, errType: (err as Error).name }, 'tool failed');
    if (err instanceof TimeoutError || (err as Error).name === 'TimeoutError') return 'The service did not respond in time.';
    return 'The service is temporarily unavailable.';
  }
}
