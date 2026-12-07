import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import pgvector from 'pgvector';
import type pg from 'pg';
import { z } from 'zod';
import type { LlmGateway } from '../llm/router.ts';
import type { Logger } from '../observability/logger.ts';
import { structuredChat } from '../agent/structured.ts';
import { chunkMarkdown, parseDocument, type Chunk, type ParsedDocument } from './markdown.ts';
import type { Embedder } from './embedder.ts';
import { EMBEDDING_DIMENSIONS } from '../infra/migrations.ts';

export interface IngestDeps {
  pool: pg.Pool;
  embedder: Embedder;
  /** Generates contextual-retrieval prefixes; omit to skip (faster, lower recall). */
  llm?: LlmGateway;
  logger: Logger;
}

export interface IngestReport {
  ingested: string[];
  unchanged: string[];
  removed: string[];
  failed: { slug: string; error: string }[];
  chunks: number;
}

const FTS_CONFIG: Record<string, string> = { en: 'english', de: 'german', fr: 'french', it: 'italian', es: 'spanish' };
const contextSchema = z.object({ context: z.string().max(400) });

/** Contextual retrieval: a 1–2 sentence situating summary prepended to each chunk before embedding. */
async function contextualize(llm: LlmGateway, doc: ParsedDocument, chunk: Chunk, log: Logger): Promise<string> {
  try {
    const { data } = await structuredChat(llm, contextSchema, {
      role: 'router',
      task: 'kb_context',
      messages: [
        {
          role: 'system',
          content:
            'Write 1-2 short sentences that situate the CHUNK within the DOCUMENT, to improve search retrieval (who it applies to, what it is about). Do not repeat the chunk. Return JSON {"context": "..."}.',
        },
        { role: 'user', content: `<document title="${doc.meta.title}">\n${doc.body.slice(0, 6000)}\n</document>\n<chunk heading="${chunk.heading}">\n${chunk.content}\n</chunk>` },
      ],
    });
    return data.context.trim();
  } catch (err) {
    log.warn({ slug: doc.slug, heading: chunk.heading, err: (err as Error).message }, 'contextualization failed, embedding without context');
    return '';
  }
}

export function embeddingText(title: string, chunk: Pick<Chunk, 'heading' | 'content'>, context: string): string {
  return `${title} › ${chunk.heading}\n${context ? `${context}\n` : ''}${chunk.content}`;
}

/**
 * Idempotent ingestion: a document is re-chunked and re-embedded only when its checksum
 * (content + chunker version + embedding model) changed; documents whose files disappeared are removed.
 */
export async function ingestDirectory(dir: string, deps: IngestDeps, opts: { prune?: boolean; force?: boolean } = {}): Promise<IngestReport> {
  const { pool, embedder, llm, logger } = deps;
  const report: IngestReport = { ingested: [], unchanged: [], removed: [], failed: [], chunks: 0 };
  const files = (await readdir(dir)).filter((f) => f.endsWith('.md') && f.toLowerCase() !== 'readme.md').sort();
  const existing = new Map(
    (await pool.query<{ slug: string; checksum: string }>('SELECT slug, checksum FROM kb_documents')).rows.map((r) => [r.slug, r.checksum]),
  );

  for (const file of files) {
    const slug = basename(file, '.md');
    try {
      const doc = parseDocument(slug, await readFile(join(dir, file), 'utf8'), embedder.model);
      if (!opts.force && existing.get(slug) === doc.checksum) {
        report.unchanged.push(slug);
        continue;
      }
      const chunks = chunkMarkdown(doc.meta.title, doc.body);
      const contexts = llm ? await Promise.all(chunks.map((c) => contextualize(llm, doc, c, logger))) : chunks.map(() => '');
      const vectors = await embedder.embed(chunks.map((c, i) => embeddingText(doc.meta.title, c, contexts[i])));
      if (vectors.some((v) => v.length !== EMBEDDING_DIMENSIONS)) {
        throw new Error(`embedding model ${embedder.model} returned ${vectors[0]?.length}-d vectors; schema expects ${EMBEDDING_DIMENSIONS}`);
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO kb_documents (slug, source, title, lang, audience, url, checksum, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (slug) DO UPDATE SET source = EXCLUDED.source, title = EXCLUDED.title, lang = EXCLUDED.lang,
             audience = EXCLUDED.audience, url = EXCLUDED.url, checksum = EXCLUDED.checksum, updated_at = EXCLUDED.updated_at,
             version = kb_documents.version + 1, ingested_at = now()
           RETURNING id`,
          [slug, doc.meta.source, doc.meta.title, doc.meta.lang, doc.meta.audience, doc.meta.url ?? null, doc.checksum, doc.meta.updated_at],
        );
        const documentId = rows[0].id;
        await client.query('DELETE FROM kb_chunks WHERE document_id = $1', [documentId]);
        for (const [i, c] of chunks.entries()) {
          await client.query(
            `INSERT INTO kb_chunks (document_id, position, heading, content, context_prefix, embedding, embedding_model, fts_config, metadata)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::regconfig, $9)`,
            [documentId, c.position, c.heading, c.content, contexts[i], pgvector.toSql(vectors[i]), embedder.model, FTS_CONFIG[doc.meta.lang] ?? 'simple', { slug }],
          );
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
      report.ingested.push(slug);
      report.chunks += chunks.length;
      logger.info({ slug, chunks: chunks.length }, 'kb document ingested');
    } catch (err) {
      report.failed.push({ slug, error: (err as Error).message });
      logger.error({ slug, err: (err as Error).message }, 'kb document failed');
    }
  }

  if (opts.prune !== false) {
    const present = files.map((f) => basename(f, '.md'));
    const { rows } = await pool.query<{ slug: string }>('DELETE FROM kb_documents WHERE NOT (slug = ANY($1::text[])) RETURNING slug', [present]);
    report.removed = rows.map((r) => r.slug);
  }
  return report;
}
