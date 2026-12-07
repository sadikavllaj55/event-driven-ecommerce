import { z } from 'zod';
import type { EventConsumer } from '../consumer.ts';
import type { ProductIndexer } from '../../products/indexer.ts';

const productEvent = z.object({ product_id: z.uuid() });

/** product.* → re-index the product from its current state (thin events, order-insensitive). */
export function registerProductHandlers(consumer: EventConsumer, indexer: Pick<ProductIndexer, 'indexOne'>): void {
  for (const key of ['product.created', 'product.updated', 'product.status_changed', 'product.deleted']) {
    consumer.on(key, async (event, _meta, tx) => {
      await indexer.indexOne(productEvent.parse(event).product_id, tx);
    });
  }
}
