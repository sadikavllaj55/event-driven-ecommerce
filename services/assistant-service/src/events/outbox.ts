import type pg from 'pg';
import type { Logger } from '../observability/logger.ts';
import type { RabbitConnection } from './rabbitmq.ts';

type Queryable = Pick<pg.Pool | pg.PoolClient, 'query'>;

/** Transactional outbox: write the event with the business change; the relay publishes it later. */
export class Outbox {
  readonly #pool: pg.Pool;
  #onEnqueue: () => void = () => {};
  constructor(pool: pg.Pool) {
    this.#pool = pool;
  }

  async enqueue(routingKey: string, payload: unknown, db: Queryable = this.#pool): Promise<string> {
    const { rows } = await db.query<{ id: string }>('INSERT INTO assistant_outbox (routing_key, payload) VALUES ($1, $2) RETURNING id', [routingKey, payload]);
    this.#onEnqueue();
    return rows[0].id;
  }

  /** Lets the relay publish right away instead of waiting for its next tick. */
  onEnqueue(fn: () => void): void {
    this.#onEnqueue = fn;
  }
}

export interface OutboxRelayOptions {
  pool: pg.Pool;
  rabbit: Pick<RabbitConnection, 'publish' | 'isConnected'>;
  logger: Logger;
  intervalMs?: number;
  batchSize?: number;
}

/** Publishes pending outbox rows with broker confirms; failures back off exponentially (max 5 min). */
export class OutboxRelay {
  readonly #o: Required<OutboxRelayOptions>;
  #timer: NodeJS.Timeout | undefined;
  #running = false;
  #again = false;

  constructor(opts: OutboxRelayOptions) {
    this.#o = { intervalMs: 1_000, batchSize: 50, ...opts };
  }

  start(): void {
    this.#timer = setInterval(() => void this.flush(), this.#o.intervalMs);
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
  }

  nudge(): void {
    void this.flush();
  }

  /** Publishes one batch; returns how many rows were published. Safe to call concurrently (SKIP LOCKED). */
  async flush(): Promise<number> {
    if (this.#running) {
      this.#again = true;
      return 0;
    }
    if (!this.#o.rabbit.isConnected) return 0;
    this.#running = true;
    let published = 0;
    const client = await this.#o.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string; routing_key: string; payload: unknown; attempts: number }>(
        `SELECT id, routing_key, payload, attempts FROM assistant_outbox
         WHERE published_at IS NULL AND next_attempt_at <= now()
         ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED`,
        [this.#o.batchSize],
      );
      for (const row of rows) {
        try {
          await this.#o.rabbit.publish(row.routing_key, row.payload, { messageId: row.id });
          await client.query('UPDATE assistant_outbox SET published_at = now(), attempts = attempts + 1, last_error = NULL WHERE id = $1', [row.id]);
          published++;
        } catch (err) {
          const delaySeconds = Math.min(300, 2 ** row.attempts);
          await client.query(
            `UPDATE assistant_outbox SET attempts = attempts + 1, last_error = $2, next_attempt_at = now() + make_interval(secs => $3) WHERE id = $1`,
            [row.id, (err as Error).message.slice(0, 500), delaySeconds],
          );
          this.#o.logger.warn({ id: row.id, routingKey: row.routing_key, errType: (err as Error).name }, 'outbox publish failed');
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      this.#o.logger.error({ errType: (err as Error).name }, 'outbox relay failed');
    } finally {
      client.release();
      this.#running = false;
    }
    if (this.#again) {
      this.#again = false;
      void this.flush();
    }
    return published;
  }

  async purgePublished(olderThanDays = 7): Promise<number> {
    const r = await this.#o.pool.query(`DELETE FROM assistant_outbox WHERE published_at < now() - make_interval(days => $1)`, [olderThanDays]);
    return r.rowCount ?? 0;
  }
}
