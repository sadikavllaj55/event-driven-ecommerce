import { createHash } from 'node:crypto';
import type pg from 'pg';
import { PROMPT_VERSION } from '../agent/prompts.ts';

export interface PromptVariant {
  id: string;
  name: string;
  version: number;
  instructions: string;
  trafficPercent: number;
  messages: number;
  answered: number;
  handoffs: number;
  positiveRatings: number;
  negativeRatings: number;
}

export interface SelectedPrompt {
  promptVersion: string;
  instructions: string;
}

type PromptRolloutFlagReader = () => Promise<boolean>;

export class PromptVariantNotFoundError extends Error {}

export class PromptVariantService {
  readonly #pool: pg.Pool;
  readonly #rolloutFlagReader: PromptRolloutFlagReader;
  readonly #rolloutFlagTtlMs: number;
  #rolloutFlagCache: { enabled: boolean; expiresAt: number } | undefined;

  constructor(pool: pg.Pool, rolloutFlagReader: PromptRolloutFlagReader = async () => false, rolloutFlagTtlMs = 5_000) {
    this.#pool = pool;
    this.#rolloutFlagReader = rolloutFlagReader;
    this.#rolloutFlagTtlMs = rolloutFlagTtlMs;
  }

  async #isRolloutEnabled(): Promise<boolean> {
    if (this.#rolloutFlagCache && this.#rolloutFlagCache.expiresAt > Date.now()) return this.#rolloutFlagCache.enabled;
    const enabled = await this.#rolloutFlagReader();
    this.#rolloutFlagCache = { enabled, expiresAt: Date.now() + this.#rolloutFlagTtlMs };
    return enabled;
  }

  async list(): Promise<PromptVariant[]> {
    const { rows } = await this.#pool.query<PromptVariant>(
      `SELECT p.id, p.name, p.version, p.instructions, p.traffic_percent AS "trafficPercent",
              COALESCE(m.messages, 0)::int AS messages, COALESCE(m.answered, 0)::int AS answered,
              COALESCE(m.handoffs, 0)::int AS handoffs,
              COALESCE(f.positive, 0)::int AS "positiveRatings", COALESCE(f.negative, 0)::int AS "negativeRatings"
       FROM assistant_prompt_variants p
       LEFT JOIN (
         SELECT prompt_version, count(*)::int AS messages,
                count(*) FILTER (WHERE finish_reason = 'answered')::int AS answered,
                count(*) FILTER (WHERE finish_reason = 'handoff')::int AS handoffs
         FROM assistant_messages WHERE role = 'assistant' GROUP BY prompt_version
       ) m ON m.prompt_version = p.name || '@v' || p.version
       LEFT JOIN (
         SELECT m.prompt_version, count(*) FILTER (WHERE f.rating = 1)::int AS positive,
                count(*) FILTER (WHERE f.rating = -1)::int AS negative
         FROM assistant_messages m JOIN assistant_feedback f ON f.message_id = m.id
         WHERE m.role = 'assistant' GROUP BY m.prompt_version
       ) f ON f.prompt_version = p.name || '@v' || p.version
       ORDER BY p.name, p.version DESC`,
    );
    return rows;
  }

  async create(name: string, instructions: string): Promise<PromptVariant> {
    if (name === 'baseline') throw new RangeError('baseline is a reserved prompt variant name');
    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`assistant:prompt:${name}`]);
      const { rows: versionRows } = await client.query<{ version: number }>(
        'SELECT COALESCE(max(version), 0)::int + 1 AS version FROM assistant_prompt_variants WHERE name = $1',
        [name],
      );
      const version = versionRows[0].version;
      const { rows } = await client.query<PromptVariant>(
        `INSERT INTO assistant_prompt_variants (name, version, instructions)
         VALUES ($1, $2, $3)
         RETURNING id, name, version, instructions, traffic_percent AS "trafficPercent"`,
        [name, version, instructions],
      );
      await client.query('COMMIT');
      return { ...rows[0], messages: 0, answered: 0, handoffs: 0, positiveRatings: 0, negativeRatings: 0 };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async setTraffic(allocations: Array<{ id: string; trafficPercent: number }>): Promise<void> {
    if (allocations.some((item) => !Number.isInteger(item.trafficPercent) || item.trafficPercent < 0 || item.trafficPercent > 100)) {
      throw new RangeError('traffic percentages must be whole numbers from 0 to 100');
    }
    if (new Set(allocations.map((item) => item.id)).size !== allocations.length) {
      throw new RangeError('prompt variant ids must be unique');
    }
    if (allocations.length > 0 && allocations.reduce((sum, item) => sum + item.trafficPercent, 0) !== 100) {
      throw new RangeError('traffic percentages must total 100');
    }

    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('assistant:prompt-traffic'))");
      await client.query('UPDATE assistant_prompt_variants SET traffic_percent = 0');
      for (const item of allocations) {
        const { rowCount } = await client.query(
          'UPDATE assistant_prompt_variants SET traffic_percent = $2 WHERE id = $1',
          [item.id, item.trafficPercent],
        );
        if (rowCount !== 1) throw new PromptVariantNotFoundError(`prompt variant not found: ${item.id}`);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async select(userId: string): Promise<SelectedPrompt> {
    if (!(await this.#isRolloutEnabled())) return { promptVersion: `baseline@${PROMPT_VERSION}`, instructions: '' };

    const { rows } = await this.#pool.query<{ name: string; version: number; instructions: string; traffic_percent: number }>(
      `SELECT name, version, instructions, traffic_percent
       FROM assistant_prompt_variants WHERE traffic_percent > 0
       ORDER BY name, version, id`,
    );
    if (rows.length === 0) return { promptVersion: `baseline@${PROMPT_VERSION}`, instructions: '' };
    if (rows.reduce((sum, variant) => sum + variant.traffic_percent, 0) !== 100) {
      throw new Error('active prompt variant traffic percentages do not total 100');
    }

    const bucket = createHash('sha256').update(userId).digest().readUInt32BE(0) % 100;
    let boundary = 0;
    for (const variant of rows) {
      boundary += variant.traffic_percent;
      if (bucket < boundary) {
        return { promptVersion: `${variant.name}@v${variant.version}`, instructions: variant.instructions };
      }
    }
    throw new Error('active prompt variant traffic allocation could not select a variant');
  }
}
