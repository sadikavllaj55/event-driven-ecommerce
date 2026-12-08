import amqp, { type ChannelModel, type ConfirmChannel } from 'amqplib';
import type { Logger } from '../observability/logger.ts';

/**
 * Resilient RabbitMQ connection: connects in the background with exponential backoff
 * and reconnects on close, so the service can boot (and report not-ready) while the broker is down.
 */
export class RabbitConnection {
  #connection: ChannelModel | undefined;
  #channel: ConfirmChannel | undefined;
  #closing = false;
  #attempt = 0;
  readonly #onConnect: ((connection: ChannelModel) => Promise<void>)[] = [];
  readonly url: string;
  readonly exchange: string;
  readonly logger: Logger;

  constructor(url: string, exchange: string, logger: Logger) {
    this.url = url;
    this.exchange = exchange;
    this.logger = logger;
  }

  /** Registers topology/consumer setup that runs after every (re)connect. */
  onConnect(setup: (connection: ChannelModel) => Promise<void>): void {
    this.#onConnect.push(setup);
    if (this.#connection) void setup(this.#connection).catch((err) => this.logger.error({ errType: (err as Error).name }, 'rabbitmq setup failed'));
  }

  get isConnected(): boolean {
    return this.#channel !== undefined;
  }

  start(): void {
    void this.#connect();
  }

  async #connect(): Promise<void> {
    if (this.#closing) return;
    try {
      const connection = await amqp.connect(this.url, { clientProperties: { connection_name: 'assistant-service' } });
      connection.on('error', (err) => this.logger.warn({ errType: err.name }, 'rabbitmq connection error'));
      connection.on('close', () => {
        this.#connection = undefined;
        this.#channel = undefined;
        if (!this.#closing) {
          this.logger.warn('rabbitmq connection closed, reconnecting');
          this.#scheduleReconnect();
        }
      });
      const channel = await connection.createConfirmChannel();
      await channel.assertExchange(this.exchange, 'topic', { durable: true });
      this.#connection = connection;
      this.#channel = channel;
      this.#attempt = 0;
      this.logger.info({ exchange: this.exchange }, 'rabbitmq connected');
      for (const setup of this.#onConnect) {
        await setup(connection).catch((err) => this.logger.error({ errType: (err as Error).name }, 'rabbitmq setup failed'));
      }
    } catch (err) {
      this.logger.warn({ errType: (err as Error).name }, 'rabbitmq connect failed');
      this.#scheduleReconnect();
    }
  }

  #scheduleReconnect(): void {
    const delay = Math.min(30_000, 500 * 2 ** this.#attempt++);
    setTimeout(() => void this.#connect(), delay).unref();
  }

  async ping(): Promise<void> {
    if (!this.#channel) throw new Error('not connected');
    await this.#channel.checkExchange(this.exchange);
  }

  /** Publishes a persistent JSON event and waits for the broker confirm. */
  async publish(routingKey: string, payload: unknown, opts: { messageId?: string; exchange?: string; headers?: Record<string, unknown> } = {}): Promise<void> {
    const channel = this.#channel;
    if (!channel) throw new Error('rabbitmq not connected');
    const body = Buffer.from(JSON.stringify(payload));
    await new Promise<void>((resolve, reject) => {
      channel.publish(
        opts.exchange ?? this.exchange,
        routingKey,
        body,
        { persistent: true, contentType: 'application/json', timestamp: Math.floor(Date.now() / 1000), messageId: opts.messageId, headers: opts.headers },
        (err) => (err ? reject(err) : resolve()),
      );
    });
  }

  async close(): Promise<void> {
    this.#closing = true;
    await this.#connection?.close().catch(() => {});
  }
}
