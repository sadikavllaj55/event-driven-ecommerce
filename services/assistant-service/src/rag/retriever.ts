import type { KnowledgeChunk } from '../agent/types.ts';

export interface RetrieveOptions {
  language: string;
  k: number;
  signal: AbortSignal;
  /** Restrict to documents for this audience (plus `all`). */
  audience?: 'buyer' | 'seller';
  /** Ignore documents not updated within this many days. */
  maxAgeDays?: number;
}

export interface Retriever {
  retrieve(query: string, opts: RetrieveOptions): Promise<KnowledgeChunk[]>;
}

/** Placeholder until the hybrid pgvector + BM25 retriever lands (Phase 5); answers then fall back to "not sure + handoff". */
export class NullRetriever implements Retriever {
  async retrieve(): Promise<KnowledgeChunk[]> {
    return [];
  }
}
