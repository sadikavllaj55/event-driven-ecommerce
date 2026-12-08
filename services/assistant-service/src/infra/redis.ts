import { Redis } from 'ioredis';
import type { Logger } from '../observability/logger.ts';

export function createRedis(url: string, logger: Logger): Redis {
  // Connect eagerly: with the offline queue disabled, commands issued before the first
  // connection would fail (a lazy client only connected once /ready was probed).
  const redis = new Redis(url, {
    lazyConnect: false,
    maxRetriesPerRequest: 2,
    enableOfflineQueue: false,
    retryStrategy: (times) => Math.min(times * 200, 5_000),
  });
  redis.on('error', (err) => logger.warn({ errType: err.name }, 'redis error'));
  return redis;
}

export async function pingRedis(redis: Redis): Promise<void> {
  if (redis.status === 'wait') await redis.connect();
  const reply = await redis.ping();
  if (reply !== 'PONG') throw new Error(`unexpected PING reply: ${reply}`);
}
