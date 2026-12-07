import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function notFound(req: Request, res: Response) {
  res.status(404).json({ error: 'not_found', message: `${req.method} ${req.path} not found`, requestId: req.ctx?.requestId });
}

// Express identifies error handlers by arity, so all four params are required.
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  const requestId = req.ctx?.requestId;
  if (err instanceof ZodError) {
    return res.status(400).json({ error: 'validation_error', issues: err.issues, requestId });
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.code, message: err.message, requestId });
  }
  // body-parser errors carry a status (e.g. 400 invalid JSON, 413 too large).
  const status = (err as { status?: number }).status;
  if (status && status >= 400 && status < 500) {
    return res.status(status).json({ error: 'bad_request', message: (err as Error).message, requestId });
  }
  req.ctx?.log.error({ err }, 'unhandled error');
  res.status(500).json({ error: 'internal_error', message: 'Something went wrong', requestId });
}
