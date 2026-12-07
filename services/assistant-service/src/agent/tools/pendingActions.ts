import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

export interface PendingAction {
  id: string;
  userId: string;
  conversationId: string;
  tool: string;
  args: Record<string, unknown>;
  label: string;
  expiresAt: string;
}

/** Write actions proposed by the agent wait here until the user confirms them in the UI. */
export interface PendingActionStore {
  create(action: Omit<PendingAction, 'id' | 'expiresAt'>): Promise<PendingAction>;
  /** Atomically removes and returns the action if it exists and belongs to `userId` (one-time use). */
  consume(id: string, userId: string): Promise<PendingAction | null>;
}

const KEY = (id: string) => `assistant:action:${id}`;

export class RedisPendingActionStore implements PendingActionStore {
  readonly #redis: Redis;
  readonly #ttlSeconds: number;
  constructor(redis: Redis, ttlSeconds = 15 * 60) {
    this.#redis = redis;
    this.#ttlSeconds = ttlSeconds;
  }

  async create(a: Omit<PendingAction, 'id' | 'expiresAt'>): Promise<PendingAction> {
    const action: PendingAction = { ...a, id: randomUUID(), expiresAt: new Date(Date.now() + this.#ttlSeconds * 1000).toISOString() };
    await this.#redis.set(KEY(action.id), JSON.stringify(action), 'EX', this.#ttlSeconds);
    return action;
  }

  async consume(id: string, userId: string): Promise<PendingAction | null> {
    // Check ownership before deleting so another user can't burn someone else's action.
    const raw = await this.#redis.get(KEY(id));
    if (!raw || (JSON.parse(raw) as PendingAction).userId !== userId) return null;
    const taken = await this.#redis.getdel(KEY(id));
    return taken ? (JSON.parse(taken) as PendingAction) : null;
  }
}

export class InMemoryPendingActionStore implements PendingActionStore {
  readonly actions = new Map<string, PendingAction>();
  async create(a: Omit<PendingAction, 'id' | 'expiresAt'>): Promise<PendingAction> {
    const action: PendingAction = { ...a, id: randomUUID(), expiresAt: new Date(Date.now() + 900_000).toISOString() };
    this.actions.set(action.id, action);
    return action;
  }
  async consume(id: string, userId: string): Promise<PendingAction | null> {
    const action = this.actions.get(id);
    if (!action || action.userId !== userId || Date.parse(action.expiresAt) < Date.now()) return null;
    this.actions.delete(id);
    return action;
  }
}
