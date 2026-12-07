import { createHash } from 'node:crypto';
import { z } from 'zod';

/** Bump when chunking changes so every document is re-ingested. */
export const CHUNKER_VERSION = 1;

export const frontMatterSchema = z.object({
  title: z.string().min(1),
  lang: z.string().regex(/^[a-z]{2}$/),
  audience: z.enum(['all', 'buyer', 'seller']),
  updated_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  url: z.string().optional(),
  source: z.string().min(1),
});
export type FrontMatter = z.infer<typeof frontMatterSchema>;

export interface ParsedDocument {
  slug: string;
  meta: FrontMatter;
  body: string;
  checksum: string;
}

export interface Chunk {
  position: number;
  heading: string;
  content: string;
}

/** Parses `---` front-matter (flat `key: value` pairs) and validates it. */
export function parseDocument(slug: string, raw: string, salt = ''): ParsedDocument {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) throw new Error(`${slug}: missing front-matter`);
  const fields: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([a-z_]+):\s*(.*)$/.exec(line.trim());
    if (kv) fields[kv[1]] = kv[2].replace(/^["']|["']$/g, '');
  }
  const meta = frontMatterSchema.safeParse(fields);
  if (!meta.success) throw new Error(`${slug}: invalid front-matter: ${meta.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join(', ')}`);
  const checksum = createHash('sha256').update(`${CHUNKER_VERSION}\n${salt}\n${raw}`).digest('hex');
  return { slug, meta: meta.data, body: match[2].trim(), checksum };
}

/** Rough token estimate (≈ 4 chars/token for English); good enough for chunk sizing. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

/**
 * Heading-aware chunking: one chunk per `##` section; sections above `maxTokens` are split on
 * paragraph boundaries into windows with ~15 % overlap. Text before the first heading uses the title.
 */
export function chunkMarkdown(title: string, body: string, maxTokens = 600, overlap = 0.15): Chunk[] {
  const sections: { heading: string; text: string }[] = [];
  let current = { heading: title, text: '' };
  for (const line of body.split(/\r?\n/)) {
    const h = /^##\s+(.+)$/.exec(line);
    if (h) {
      if (current.text.trim()) sections.push(current);
      current = { heading: h[1].trim(), text: '' };
    } else {
      current.text += `${line}\n`;
    }
  }
  if (current.text.trim()) sections.push(current);

  const chunks: Chunk[] = [];
  for (const s of sections) {
    const text = s.text.trim();
    if (estimateTokens(text) <= maxTokens) {
      chunks.push({ position: chunks.length, heading: s.heading, content: text });
      continue;
    }
    const paragraphs = text.split(/\n\s*\n/);
    let window: string[] = [];
    const flush = () => {
      if (window.length) chunks.push({ position: chunks.length, heading: s.heading, content: window.join('\n\n') });
    };
    for (const p of paragraphs) {
      if (window.length && estimateTokens([...window, p].join('\n\n')) > maxTokens) {
        flush();
        // Carry trailing paragraphs worth ~overlap of the window into the next one.
        const keep: string[] = [];
        for (let i = window.length - 1; i >= 0 && estimateTokens(keep.join('\n\n')) < maxTokens * overlap; i--) keep.unshift(window[i]);
        window = keep.length < window.length ? keep : [];
      }
      window.push(p);
    }
    flush();
  }
  return chunks;
}
