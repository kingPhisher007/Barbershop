// Test helpers: real Postgres 16 in a scratch dir + a running app on an ephemeral port.
//
//   const env = await startTestEnv();            // starts PG (once per test file), migrates, seeds, listens
//   const r = await env.api('POST', '/api/bookings', { body: {...} });   // {status, body, headers}
//   const cookie = await env.staffCookie('kojo');  // signed session cookie, for staff routes without /auth/login
//   await env.reset();                            // clear bookings/customers/walkins/alerts_log between tests
//   await env.stop();                             // in after()
//
// Clock: env.setNow(date) controls the app's `now` (default Monday 2030-01-07 08:00 UTC, so
// 2030-01-08 is a Tuesday and 2030-01-13 a Sunday).
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { signToken, COOKIE_NAME } from '../src/middleware/auth.js';
import { seed } from '../src/seed.js';

export const PG_BIN = process.env.PG_BIN || '/usr/lib/postgresql/16/bin';
export const PG_PORT = Number(process.env.TEST_PG_PORT || 54329);
export const SEED_PASSWORD = 'test-password-123';
export const DEFAULT_NOW = '2030-01-07T08:00:00Z';

function asPostgres(cmd) {
  if (process.getuid && process.getuid() === 0) {
    return execFileSync('su', ['postgres', '-s', '/bin/sh', '-c', cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  }
  return execFileSync('/bin/sh', ['-c', cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Start a throwaway Postgres cluster. Returns {url, stop()}. */
export async function startPostgres() {
  if (process.env.TEST_DATABASE_URL) {
    const url = process.env.TEST_DATABASE_URL;
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await admin.end();
    return { url, stop: async () => {} };
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'barber-pg-'));
  chmodSync(dir, 0o755);
  if (process.getuid && process.getuid() === 0) execFileSync('chown', ['postgres', dir]);
  const data = `${dir}/data`;
  asPostgres(`${PG_BIN}/initdb -D ${data} -A trust -U postgres -E UTF8 --no-sync`);
  const opts = `-p ${PG_PORT} -k ${dir} -c listen_addresses=127.0.0.1 -c fsync=off -c max_connections=60`;
  let stopped = false;
  const stopSync = () => {
    if (stopped) return;
    stopped = true;
    try { asPostgres(`${PG_BIN}/pg_ctl -D ${data} -m immediate -w stop`); } catch { /* already down */ }
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    asPostgres(`${PG_BIN}/pg_ctl -D ${data} -o "${opts}" -l ${dir}/pg.log -w -t 60 start`);
  } catch (e) {
    stopSync();
    throw new Error(`could not start Postgres on port ${PG_PORT} (is another instance running?): ${e.stderr || e.message}`);
  }
  process.on('exit', stopSync);
  const dbName = `barber_test_${Date.now()}`;
  const admin = new pg.Client({ connectionString: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres` });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
  return { url: `postgres://postgres@127.0.0.1:${PG_PORT}/${dbName}`, stop: async () => stopSync() };
}

export async function startTestEnv({ env: envOverrides = {}, now = DEFAULT_NOW } = {}) {
  const db = await startPostgres();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'barber-uploads-'));
  const config = loadConfig({
    NODE_ENV: 'test',
    JWT_SECRET: 'test-secret-test-secret-test-secret-123456',
    BCRYPT_ROUNDS: '4',
    DATABASE_URL: db.url,
    ALERT_PROVIDER: 'console',
    BOOKING_RATE_MAX: '1000',
    LOGIN_RATE_MAX: '1000',
    UPLOAD_DIR: uploadDir,
    ...envOverrides,
  });
  const pool = createPool(config);
  await migrate(pool);
  await seed(pool, { password: SEED_PASSWORD, rounds: 4 });

  const clock = { now: new Date(now) };
  const app = createApp(pool, config, { now: () => clock.now });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function api(method, url, { body, headers = {}, cookie, raw } = {}) {
    const h = { ...headers };
    if (body !== undefined && !raw) h['content-type'] = 'application/json';
    if (cookie) h.cookie = cookie;
    const res = await fetch(baseUrl + url, {
      method,
      headers: h,
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
    const text = await res.text();
    let parsed = text;
    try { parsed = text ? JSON.parse(text) : null; } catch { /* leave as text */ }
    return { status: res.status, body: parsed, headers: res.headers };
  }

  /** Session cookie for a seeded staff login (kojo, yaw, kwame, sam, clerk, admin), signed directly. */
  async function staffCookie(login) {
    const s = await pool.query('SELECT s.id, s.role, s.name, b.id AS barber_id FROM staff s LEFT JOIN barbers b ON b.staff_id = s.id WHERE s.login=$1', [login]);
    const row = s.rows[0];
    return `${COOKIE_NAME}=${signToken(config, row, row.barber_id)}`;
  }

  return {
    config, pool, app, server, baseUrl, api, staffCookie,
    ctx: app.locals.ctx,
    seedPassword: SEED_PASSWORD,
    setNow(d) { clock.now = new Date(d); },
    async reset() {
      await pool.query('TRUNCATE bookings, walkins, alerts_log, customers RESTART IDENTITY CASCADE');
    },
    async barberId(login) {
      return (await pool.query('SELECT b.id FROM barbers b JOIN staff s ON s.id=b.staff_id WHERE s.login=$1', [login])).rows[0].id;
    },
    async stop() {
      app.locals.ctx.events.close();
      await new Promise((r) => server.close(r));
      server.closeAllConnections?.();
      await pool.end();
      await db.stop();
      rmSync(uploadDir, { recursive: true, force: true });
    },
  };
}
