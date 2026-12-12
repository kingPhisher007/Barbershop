import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { createPool } from './db.js';

const SCHEMA_PATH = new URL('./schema.sql', import.meta.url);
const LOCK_KEY = 727001; // advisory lock so parallel starts do not race on CREATE

/** Apply schema.sql (idempotent). */
export async function migrate(pool) {
  const sql = readFileSync(SCHEMA_PATH, 'utf8');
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const pool = createPool(loadConfig());
  migrate(pool)
    .then(() => console.log('Schema is up to date.'))
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
