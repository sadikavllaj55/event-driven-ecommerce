import { createHash } from 'node:crypto';
import type { ChannelModel, ConfirmChannel, ConsumeMessage } from 'amqplib';
import type pg from 'pg';
import type { Logger } from '../observability/logger.ts';
import type { RabbitConnection } from './rabbitmq.ts';

export interface EventMeta {
  routingKey: string;
  eventKey: string;
  attempt: number;
}

/** Runs inside a transaction that also records the event key: effects apply exactly once. */
export type EventHandler = (event: unknown, meta: EventMeta, tx: pg.PoolClient) => Promise<void>;

export interface EventConsumerOptions {
  rabbit: RabbitConnection;
  pool: pg.Pool;
  logger: Logger;
  queue?: string;
  /** Delay per retry attempt; after the last one the message goes to `<queue>.dlq`. */
  retryDelaysMs?: number[];
  prefetch?: number;
}

const ATTEMPT = 'x-attempt';
const ORIGINAL_KEY = 'x-original-routing-key';

/**
 * Durable topic consumer with idempotent handlers, delayed retries (TTL queues that dead-letter back
 * into the main queue) and a dead-letter queue for poison messages.
 */
export class EventConsumer {
  readonly #o: Required<EventConsumerOptions>;
  readonly #handlers = new Map<string, EventHandler>();

  constructor(opts: EventConsumerOptions) {
    this.#o = { queue: 'assistant.events', retryDelaysMs: [1_000, 10_000, 60_000], prefetch: 8, ...opts };
  }

  on(routingKey: string, handler: EventHandler): this {
    this.#handlers.set(routingKey, handler);
    return this;
  }

  get routingKeys(): string[] {
    return [...this.#handlers.keys()];
  }

  start(): void {
    this.#o.rabbit.onConnect((connection) => this.#setup(connection));
  }

  async #setup(connection: ChannelModel): Promise<void> {
    const { queue, retryDelaysMs, rabbit } = this.#o;
    const ch = await connection.createConfirmChannel();
    const dlx = `${queue}.dlx`;
    await ch.assertExchange(rabbit.exchange, 'topic', { durable: true });
    await ch.assertExchange(dlx, 'direct', { durable: true });
    await ch.assertQueue(queue, { durable: true });
    await ch.assertQueue(`${queue}.dlq`, { durable: true });
    await ch.bindQueue(`${queue}.dlq`, dlx, queue);
    for (const delay of retryDelaysMs) {
      await ch.assertQueue(`${queue}.retry.${delay}`, {
        durable: true,
        arguments: { 'x-message-ttl': delay, 'x-dead-letter-exchange': '', 'x-dead-letter-routing-key': queue },
      });
    }
    for (const key of this.#handlers.keys()) await ch.bindQueue(queue, rabbit.exchange, key);
    await ch.prefetch(this.#o.prefetch);
    await ch.consume(queue, (msg) => msg && void this.handle(ch, msg));
    this.#o.logger.info({ queue, keys: this.routingKeys }, 'event consumer started');
  }

  /** Public for tests. */
  async handle(ch: Pick<ConfirmChannel, 'ack' | 'nack' | 'publish'>, msg: ConsumeMessage): Promise<void> {
    const { logger, pool } = this.#o;
    const headers = msg.properties.headers ?? {};
    const routingKey = String(headers[ORIGINAL_KEY] ?? msg.fields.routingKey);
    const attempt = Number(headers[ATTEMPT] ?? 0);
    const handler = this.#handlers.get(routingKey);
    if (!handler) return ch.ack(msg);

    let event: unknown;
    try {
      event = JSON.parse(msg.content.toString('utf8'));
    } catch {
      return this.#deadLetter(ch, msg, routingKey, attempt, 'invalid JSON', 'SyntaxError');
    }
    const eventKey = (msg.properties.messageId as string | undefined) || createHash('sha256').update(routingKey).update(msg.content).digest('hex');

    const client = await pool.connect().catch((err: Error) => err);
    if (client instanceof Error) return this.#retry(ch, msg, routingKey, attempt, client);
    try {
      await client.query('BEGIN');
      const fresh = await client.query('INSERT INTO assistant_processed_events (event_key, routing_key) VALUES ($1, $2) ON CONFLICT DO NOTHING', [eventKey, routingKey]);
      if (fresh.rowCount === 0) {
        await client.query('ROLLBACK');
        logger.debug({ routingKey, eventKey }, 'duplicate event skipped');
        return ch.ack(msg);
      }
      await handler(event, { routingKey, eventKey, attempt }, client);
      await client.query('COMMIT');
      ch.ack(msg);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      await this.#retry(ch, msg, routingKey, attempt, err as Error);
    } finally {
      client.release();
    }
  }

  async #retry(ch: Pick<ConfirmChannel, 'ack' | 'nack' | 'publish'>, msg: ConsumeMessage, routingKey: string, attempt: number, err: Error): Promise<void> {
    const delays = this.#o.retryDelaysMs;
    if (attempt >= delays.length) return this.#deadLetter(ch, msg, routingKey, attempt, err.message, err.name);
    this.#o.logger.warn({ routingKey, attempt: attempt + 1, delayMs: delays[attempt], errType: err.name }, 'event failed, scheduling retry');
    await this.#republish(ch, msg, '', `${this.#o.queue}.retry.${delays[attempt]}`, { [ATTEMPT]: attempt + 1, [ORIGINAL_KEY]: routingKey, 'x-last-error': err.message.slice(0, 500) });
  }

  async #deadLetter(
    ch: Pick<ConfirmChannel, 'ack' | 'nack' | 'publish'>,
    msg: ConsumeMessage,
    routingKey: string,
    attempt: number,
    reason: string,
    errType: string,
  ): Promise<void> {
    this.#o.logger.error({ routingKey, attempt, errType }, 'event dead-lettered');
    await this.#republish(ch, msg, `${this.#o.queue}.dlx`, this.#o.queue, { [ATTEMPT]: attempt, [ORIGINAL_KEY]: routingKey, 'x-dead-letter-reason': reason.slice(0, 500) });
  }

  /** Publishes a copy (with confirm) before acking the original; if that fails, requeue the original. */
  async #republish(ch: Pick<ConfirmChannel, 'ack' | 'nack' | 'publish'>, msg: ConsumeMessage, exchange: string, routingKey: string, headers: Record<string, unknown>): Promise<void> {
    try {
      await new Promise<void>((resolve, reject) => {
        ch.publish(exchange, routingKey, msg.content, { ...msg.properties, headers: { ...msg.properties.headers, ...headers }, persistent: true }, (err) =>
          err ? reject(err) : resolve(),
        );
      });
      ch.ack(msg);
    } catch {
      ch.nack(msg, false, true);
    }
  }

  /** Housekeeping: dedupe keys only need to outlive the broker's redelivery window. */
  async purgeProcessed(olderThanDays = 14): Promise<number> {
    const r = await this.#o.pool.query(`DELETE FROM assistant_processed_events WHERE processed_at < now() - make_interval(days => $1)`, [olderThanDays]);
    return r.rowCount ?? 0;
  }
}
