import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { trace } from '@opentelemetry/api';
import type { Logger } from '../../observability/logger.ts';

export interface RequestContext {
  requestId: string;
  traceId: string | null;
  /** Set by the API gateway from the verified JWT (X-User-ID); never trust a client-supplied value elsewhere. */
  userId: string | undefined;
  log: Logger;
}

declare module 'express-serve-static-core' {
  interface Request {
    ctx: RequestContext;
  }
}

const REQUEST_ID = /^[\w-]{1,128}$/;

export function requestContext(logger: Logger) {
  return (req: Request, res: Response, next: NextFunction) => {
    const incoming = req.header('x-request-id');
    const requestId = incoming && REQUEST_ID.test(incoming) ? incoming : randomUUID();
    const userId = req.header('x-user-id') || undefined;
    const traceId = trace.getActiveSpan()?.spanContext().traceId ?? null;
    const log = logger.child({ requestId, traceId });
    req.ctx = { requestId, traceId, userId, log };
    res.setHeader('X-Request-Id', requestId);

    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
      // Probes are high-frequency; keep them out of info logs.
      const level = req.path === '/health' || req.path === '/ready' ? 'debug' : 'info';
      req.ctx.log[level]({ method: req.method, path: req.path, status: res.statusCode, durationMs: Math.round(durationMs) }, 'request');
    });
    next();
  };
}
