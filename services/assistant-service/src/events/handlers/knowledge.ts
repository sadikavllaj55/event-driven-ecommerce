import type { EventConsumer } from '../consumer.ts';
import type { Logger } from '../../observability/logger.ts';

/**
 * `kb.document.updated` (published by KB editors, e.g. the Phase 12 admin UI): schedules a debounced,
 * idempotent re-ingestion. Bursts of edits collapse into one run; unchanged documents are skipped by checksum.
 */
export function registerKnowledgeHandlers(consumer: EventConsumer, reingest: () => Promise<unknown>, logger: Logger, debounceMs = 2_000): void {
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<unknown> = Promise.resolve();
  consumer.on('kb.document.updated', async () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      running = running
        .then(reingest)
        .catch((err: Error) => logger.error({ errType: err.name }, 'knowledge re-ingestion failed'));
    }, debounceMs);
    timer.unref();
  });
}
