import { readFileSync } from 'node:fs';

const SCHEMA_PATH = new URL('./schema.sql', import.meta.url);
const LOCK_KEY = 727001; // advisory lock so parallel starts do not race on CREATE

/** Apply one shop's schema.sql (idempotent). */
export const migrate = (pool) => migrateSql(pool, readFileSync(SCHEMA_PATH, 'utf8'));

export async function migrateSql(pool, sql) {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await client.query(sql);
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
    } catch {
      /* ignore */
    }
    client.release();
  }
}
