import type pg from 'pg';
import type { Logger } from '../observability/logger.ts';
import type { Embedder } from './embedder.ts';
import { ingestMarkdown, type IngestDeps } from './ingest.ts';
import type { LlmGateway } from '../llm/router.ts';
import { chunkMarkdown, parseDocument } from './markdown.ts';

export interface KnowledgeDocument {
  id: string;
  slug: string;
  title: string;
  source: string;
  lang: string;
  audience: 'all' | 'buyer' | 'seller';
  url: string | null;
  version: number;
  updated_at: string;
  ingested_at: string;
  enabled: boolean;
  chunk_count: number;
}

export interface KnowledgeDocumentDetail extends KnowledgeDocument {
  markdown: string;
}

export class KnowledgeDocumentNotFoundError extends Error {}
export class KnowledgeDocumentValidationError extends Error {}

export class KnowledgeManagementService {
  readonly #pool: pg.Pool;
  readonly #deps: IngestDeps;

  constructor(options: { pool: pg.Pool; embedder: Embedder; logger: Logger; llm?: LlmGateway }) {
    this.#pool = options.pool;
    this.#deps = options;
  }

  async list(): Promise<KnowledgeDocument[]> {
    const { rows } = await this.#pool.query<KnowledgeDocument>(
      `SELECT d.id, d.slug, d.title, d.source, d.lang, d.audience, d.url, d.version,
              d.updated_at::text AS updated_at, d.ingested_at::text AS ingested_at, d.enabled,
              count(c.id)::int AS chunk_count
       FROM kb_documents d LEFT JOIN kb_chunks c ON c.document_id = d.id
       GROUP BY d.id ORDER BY d.title, d.slug`,
    );
    return rows;
  }

  async get(slug: string): Promise<KnowledgeDocumentDetail> {
    const { rows } = await this.#pool.query<KnowledgeDocumentDetail>(
      `SELECT d.id, d.slug, d.title, d.source, d.lang, d.audience, d.url, d.version,
              d.updated_at::text AS updated_at, d.ingested_at::text AS ingested_at, d.enabled,
              d.markdown, count(c.id)::int AS chunk_count
       FROM kb_documents d LEFT JOIN kb_chunks c ON c.document_id = d.id
       WHERE d.slug = $1 GROUP BY d.id`,
      [slug],
    );
    if (!rows[0]) throw new KnowledgeDocumentNotFoundError(`knowledge document not found: ${slug}`);
    return rows[0];
  }

  async save(slug: string, markdown: string): Promise<KnowledgeDocumentDetail> {
    try {
      const doc = parseDocument(slug, markdown, this.#deps.embedder.model);
      if (chunkMarkdown(doc.meta.title, doc.body).length === 0) {
        throw new KnowledgeDocumentValidationError(`${slug}: document must contain non-empty body text`);
      }
    } catch (err) {
      if (err instanceof KnowledgeDocumentValidationError) throw err;
      throw new KnowledgeDocumentValidationError((err as Error).message);
    }
    await ingestMarkdown(slug, markdown, this.#deps, { managed: true });
    return this.get(slug);
  }

  async setEnabled(slug: string, enabled: boolean): Promise<KnowledgeDocument> {
    const { rows } = await this.#pool.query<KnowledgeDocument>(
      `UPDATE kb_documents SET enabled = $2, managed = true, ingested_at = now()
       WHERE slug = $1
       RETURNING id, slug, title, source, lang, audience, url, version, updated_at::text AS updated_at,
                 ingested_at::text AS ingested_at, enabled,
                 (SELECT count(*)::int FROM kb_chunks WHERE document_id = kb_documents.id) AS chunk_count`,
      [slug, enabled],
    );
    if (!rows[0]) throw new KnowledgeDocumentNotFoundError(`knowledge document not found: ${slug}`);
    return rows[0];
  }
}
