import pg from 'pg';

// DATE columns come back as 'YYYY-MM-DD' strings (no timezone shifting); COUNT(bigint) as numbers.
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(20, (v) => Number.parseInt(v, 10));

export function createPool(config) {
  const pool = new pg.Pool({
    connectionString: config.databaseUrl,
    max: config.pgPoolMax ?? 10,
    ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
  });
  // A dropped idle connection is replaced by the pool; without a listener it would stop the whole server.
  pool.on('error', (e) => console.error('[db] idle connection lost:', e.message));
  return pool;
}

const SCHEMA_NAME = /^[a-z][a-z0-9_]{0,62}$/;
const pointedAt = new WeakMap(); // connection -> the schema its search_path is set to

/**
 * The same pool, seen from inside one schema: unqualified table names resolve there and nowhere else. Every connection handed
 * out is pointed at the schema first, so one shop's code cannot reach another shop's tables. All use of `pool` for shop
 * data must go through this. Needs session-level connections (not a transaction-mode pooler).
 */
export function scopedPool(pool, schema) {
  if (!SCHEMA_NAME.test(schema)) throw new TypeError(`bad schema name: ${schema}`);
  const connect = async () => {
    const client = await pool.connect();
    if (pointedAt.get(client) !== schema) {
      try {
        await client.query(`SET search_path TO ${schema}`);
        pointedAt.set(client, schema);
      } catch (e) {
        client.release(e);
        throw e;
      }
    }
    return client;
  };
  return {
    connect,
    async query(...args) {
      const client = await connect();
      try { return await client.query(...args); } finally { client.release(); }
    },
  };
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
