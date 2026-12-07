import type { Redis } from 'ioredis';

export interface ToolRateLimiter {
  consume(userId: string): Promise<boolean>;
}

const INCREMENT_WITH_TTL = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
  if count > tonumber(ARGV[2]) then return 0 end
  return 1
`;

/** Atomic fixed-window limit shared by assistant replicas. Redis errors fail closed. */
export class RedisToolRateLimiter implements ToolRateLimiter {
  readonly #redis: Redis;
  readonly #limit: number;
  readonly #windowSeconds: number;

  constructor(redis: Redis, limit = 60, windowSeconds = 60) {
    this.#redis = redis;
    this.#limit = limit;
    this.#windowSeconds = windowSeconds;
  }

  async consume(userId: string): Promise<boolean> {
    const result = await this.#redis.eval(INCREMENT_WITH_TTL, 1, `assistant:tool-rate:${userId}`, this.#windowSeconds, this.#limit);
    return Number(result) === 1;
  }
}
