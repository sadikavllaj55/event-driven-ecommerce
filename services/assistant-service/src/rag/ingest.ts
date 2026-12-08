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

export interface IngestDocumentResult {
  version: number;
  chunks: number;
  unchanged: boolean;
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
    log.warn({ slug: doc.slug, errType: (err as Error).name }, 'contextualization failed, embedding without context');
    return '';
  }
}

export function embeddingText(title: string, chunk: Pick<Chunk, 'heading' | 'content'>, context: string): string {
  return `${title} › ${chunk.heading}\n${context ? `${context}\n` : ''}${chunk.content}`;
}

export async function ingestMarkdown(
  slug: string,
  raw: string,
  deps: IngestDeps,
  opts: { managed?: boolean; force?: boolean } = {},
): Promise<IngestDocumentResult> {
  const { pool, embedder, llm, logger } = deps;
  const managed = opts.managed ?? false;
  const doc = parseDocument(slug, raw, embedder.model);
  const previous = await pool.query<{ id: string; checksum: string; markdown: string; version: number }>(
    'SELECT id, checksum, markdown, version FROM kb_documents WHERE slug = $1',
    [slug],
  );
  const existing = previous.rows[0];
  if (!opts.force && existing?.checksum === doc.checksum && existing.markdown === raw) {
    await pool.query('UPDATE kb_documents SET managed = $2, enabled = true WHERE id = $1', [existing.id, managed]);
    return { version: existing.version, chunks: 0, unchanged: true };
  }

  const chunks = chunkMarkdown(doc.meta.title, doc.body);
  if (chunks.length === 0) throw new Error(`${slug}: document must contain non-empty body text`);
  const contexts = llm ? await Promise.all(chunks.map((c) => contextualize(llm, doc, c, logger))) : chunks.map(() => '');
  const vectors = await embedder.embed(chunks.map((c, i) => embeddingText(doc.meta.title, c, contexts[i])));
  if (vectors.length !== chunks.length || vectors.some((v) => v.length !== EMBEDDING_DIMENSIONS)) {
    throw new Error(`embedding model ${embedder.model} returned ${vectors[0]?.length ?? 0}-d vectors; schema expects ${EMBEDDING_DIMENSIONS}`);
  }

  const client = await pool.connect();
  let version = 1;
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ id: string; version: number }>(
      `INSERT INTO kb_documents (slug, source, title, lang, audience, url, checksum, updated_at, markdown, managed, enabled)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, true)
       ON CONFLICT (slug) DO UPDATE SET source = EXCLUDED.source, title = EXCLUDED.title, lang = EXCLUDED.lang,
         audience = EXCLUDED.audience, url = EXCLUDED.url, checksum = EXCLUDED.checksum, updated_at = EXCLUDED.updated_at,
         markdown = EXCLUDED.markdown, managed = EXCLUDED.managed, enabled = true,
         version = kb_documents.version + 1, ingested_at = now()
       RETURNING id, version`,
      [slug, doc.meta.source, doc.meta.title, doc.meta.lang, doc.meta.audience, doc.meta.url ?? null, doc.checksum, doc.meta.updated_at, raw, managed],
    );
    const documentId = rows[0].id;
    version = rows[0].version;
    await client.query('DELETE FROM kb_chunks WHERE document_id = $1', [documentId]);
    for (const [i, chunk] of chunks.entries()) {
      await client.query(
        `INSERT INTO kb_chunks (document_id, position, heading, content, context_prefix, embedding, embedding_model, fts_config, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::regconfig, $9)`,
        [documentId, chunk.position, chunk.heading, chunk.content, contexts[i], pgvector.toSql(vectors[i]), embedder.model, FTS_CONFIG[doc.meta.lang] ?? 'simple', { slug }],
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  logger.info({ slug, chunks: chunks.length, version }, 'kb document ingested');
  return { version, chunks: chunks.length, unchanged: false };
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
    (await pool.query<{ slug: string; managed: boolean }>('SELECT slug, managed FROM kb_documents')).rows.map((r) => [r.slug, r.managed]),
  );

  for (const file of files) {
    const slug = basename(file, '.md');
    try {
      if (existing.get(slug)) {
        report.unchanged.push(slug);
        continue;
      }
      const result = await ingestMarkdown(slug, await readFile(join(dir, file), 'utf8'), deps, { managed: false, force: opts.force });
      if (result.unchanged) report.unchanged.push(slug);
      else {
        report.ingested.push(slug);
        report.chunks += result.chunks;
      }
    } catch (err) {
      report.failed.push({ slug, error: (err as Error).message });
      logger.error({ slug, errType: (err as Error).name }, 'kb document failed');
    }
  }

  if (opts.prune !== false) {
    const present = files.map((f) => basename(f, '.md'));
    const { rows } = await pool.query<{ slug: string }>(
      'DELETE FROM kb_documents WHERE managed = false AND NOT (slug = ANY($1::text[])) RETURNING slug',
      [present],
    );
    report.removed = rows.map((r) => r.slug);
  }
  return report;
}
