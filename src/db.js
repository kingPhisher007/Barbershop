import pg from 'pg';

// DATE columns come back as 'YYYY-MM-DD' strings (no timezone shifting); COUNT(bigint) as numbers.
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(20, (v) => Number.parseInt(v, 10));

export function createPool(config) {
  return new pg.Pool({
    connectionString: config.databaseUrl,
    max: config.pgPoolMax ?? 10,
    ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
  });
}

/** Run fn(client) inside a transaction. Commits on success, rolls back on throw. */
export async function withTx(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  } finally {
    client.release();
  }
}
