import type { Request, Response, NextFunction } from 'express';

// Configuration
const WINDOW_MS = 60_000; // 10 second window
const MAX_REQUESTS = 100; // max requests per window per IP

// In-memory store: IP -> list of request timestamps
const requests = new Map<string, number[]>();

export function rateLimiter(req: Request, res: Response, next: NextFunction) {
  const ip = req.ip ?? 'unknown';
  const now = Date.now();

  // Get this IP's recent request timestamps (or empty list)
  const timestamps = requests.get(ip) ?? [];

  // Keep only timestamps within the current window
  const recent = timestamps.filter((t) => now - t < WINDOW_MS);

  if (recent.length >= MAX_REQUESTS) {
    // Too many requests in the window
    const oldest = recent[0];
    const retryAfter = Math.ceil((WINDOW_MS - (now - oldest)) / 1000);

    res.setHeader('Retry-After', String(retryAfter));
    return res.status(429).json({
      error: 'too many requests',
      retry_after_seconds: retryAfter,
    });
  }

  // Record this request and allow it
  recent.push(now);
  requests.set(ip, recent);

  next();
}

export interface RateLimiterOptions {
  limit: number;
  windowMs: number;
  key: (req: Request) => string | undefined;
  onLimit?: () => void;
  now?: () => number;
}

/** Fixed-window limiter for authenticated endpoints, keyed by the verified account identity. */
export function createRateLimiter(options: RateLimiterOptions) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  let nextCleanup = 0;
  const now = options.now ?? Date.now;

  return (req: Request, res: Response, next: NextFunction) => {
    const identity = options.key(req);
    if (!identity?.trim()) return res.status(401).json({ error: 'authenticated identity is required' });

    const timestamp = now();
    if (timestamp >= nextCleanup) {
      for (const [key, bucket] of buckets) if (bucket.resetAt <= timestamp) buckets.delete(key);
      nextCleanup = timestamp + options.windowMs;
    }

    let bucket = buckets.get(identity);
    if (!bucket || bucket.resetAt <= timestamp) {
      bucket = { count: 0, resetAt: timestamp + options.windowMs };
      buckets.set(identity, bucket);
    }

    if (bucket.count >= options.limit) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - timestamp) / 1000));
      options.onLimit?.();
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({ error: 'assistant rate limit exceeded', retry_after_seconds: retryAfter });
    }

    bucket.count++;
    next();
  };
}
