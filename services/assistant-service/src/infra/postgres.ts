import pg from 'pg';
import type { Logger } from '../observability/logger.ts';

export function createPgPool(url: string, logger: Logger): pg.Pool {
  const pool = new pg.Pool({
    connectionString: url,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: 'assistant-service',
  });
  // Idle client errors (e.g. Postgres restart) must not crash the process.
  pool.on('error', (err) => logger.error({ errType: err.name }, 'postgres idle client error'));
  return pool;
}

export async function pingPostgres(pool: pg.Pool): Promise<void> {
  await pool.query('SELECT 1');
}
