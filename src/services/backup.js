// Whole-shop backup and restore: one gzip of JSON lines (the database rows plus the uploaded photos).
//
//   {"t":"meta","app":"barber","format":1,"at":"...","counts":{"staff":6,...}}
//   {"t":"row","table":"staff","row":{...}}            (one per database row, parents before children)
//   {"t":"file","name":"abc123.jpg","b64":"..."}       (one per uploaded photo)
//
// Restore REPLACES everything: it empties every table, loads the backup and fixes the id counters, all in one
// transaction, so a bad file changes nothing. Columns a backup does not have fall back to their defaults.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { withTx } from '../db.js';
import { badRequest } from '../middleware/errors.js';

export const BACKUP_FORMAT = 1;
export const BACKUP_APP = 'barber';
export const REMIND_AFTER_DAYS = 7;
const MAX_UNPACKED_BYTES = 600 * 1024 * 1024;

// Parents before children. Adding a table to the schema means adding it here (the test for "every table" guards it).
export const TABLES = ['staff', 'barbers', 'working_hours', 'time_off', 'services', 'portfolio', 'customers', 'bookings', 'walkins', 'alerts_log', 'settings', 'audit_log'];
const PK = { settings: 'key' };
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const gunzipAsync = promisify(gunzip);
const line = (o) => `${JSON.stringify(o)}\n`;

/** Async generator of backup lines, read from one consistent snapshot of the database. */
export async function* backupLines(pool, config, now = new Date()) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const data = {};
    const counts = {};
    for (const t of TABLES) {
      const q = await client.query(`SELECT row_to_json(x) AS r FROM ${t} x ORDER BY ${PK[t] || 'id'}`);
      data[t] = q.rows.map((r) => r.r);
      counts[t] = data[t].length;
    }
    yield line({ t: 'meta', app: BACKUP_APP, format: BACKUP_FORMAT, at: now.toISOString(), counts });
    for (const t of TABLES) for (const row of data[t]) yield line({ t: 'row', table: t, row });
    for (const row of data.portfolio) {
      if (!SAFE_NAME.test(row.image_path || '')) continue;
      let buf;
      try { buf = await readFile(path.join(config.uploadDir, row.image_path)); } catch { continue; } // a missing photo is skipped, not fatal
      yield line({ t: 'file', name: row.image_path, b64: buf.toString('base64') });
    }
    await client.query('COMMIT');
  } finally {
    try { await client.query('ROLLBACK'); } catch { /* already committed */ }
    client.release();
  }
}

/** When the last backup was downloaded (from the history log), and whether a new one is due. */
export async function backupStatus(db) {
  // The history line is stamped by the database clock, so measure against the database clock too.
  const q = await db.query("SELECT max(at) AS at, now() AS db_now FROM audit_log WHERE action='backup_download'");
  const { at, db_now: now } = q.rows[0];
  const days = at ? Math.floor((now - at) / 86_400_000) : null;
  return { last_backup_at: at ? at.toISOString() : null, days_since: days, due: at === null || days >= REMIND_AFTER_DAYS, remind_after_days: REMIND_AFTER_DAYS };
}

const bad = (m) => badRequest(`That backup file cannot be used: ${m}`);

/** Replace everything with the backup in `buf`. Returns {counts, files}. Throws a 400 and changes nothing if the file is bad. */
export async function restoreBackup(pool, config, buf) {
  let text;
  try { text = (await gunzipAsync(buf, { maxOutputLength: MAX_UNPACKED_BYTES })).toString('utf8'); } catch { throw bad('it is not a backup file (could not unzip it)'); }
  const lines = text.split('\n');
  let meta;
  try { meta = JSON.parse(lines[0]); } catch { throw bad('the first line is not readable'); }
  if (meta?.t !== 'meta' || meta.app !== BACKUP_APP) throw bad('it is not a backup of this app');
  if (!Number.isInteger(meta.format) || meta.format < 1 || meta.format > BACKUP_FORMAT) throw bad(`it was made by a newer version of the app (format ${meta.format}); update the app first`);

  await mkdir(config.uploadDir, { recursive: true });
  const counts = Object.fromEntries(TABLES.map((t) => [t, 0]));
  let files = 0;

  await withTx(pool, async (db) => {
    const colsQ = await db.query('SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ANY($1)', [TABLES]);
    const known = {};
    for (const c of colsQ.rows) (known[c.table_name] ||= new Set()).add(c.column_name);

    await db.query(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`);

    for (let i = 1; i < lines.length; i++) {
      if (!lines[i]) continue;
      const n = i + 1;
      let rec;
      try { rec = JSON.parse(lines[i]); } catch { throw bad(`line ${n} is not readable`); }
      if (rec?.t === 'row') {
        const t = rec.table;
        if (!TABLES.includes(t) || !rec.row || typeof rec.row !== 'object' || Array.isArray(rec.row)) throw bad(`line ${n} is not a known row`);
        const cols = Object.keys(rec.row).filter((c) => known[t].has(c));
        if (!cols.length) throw bad(`line ${n} has no usable columns`);
        const list = cols.map((c) => `"${c}"`).join(', ');
        await db.query('SAVEPOINT r');
        try {
          await db.query(`INSERT INTO ${t} (${list}) SELECT ${list} FROM json_populate_record(NULL::${t}, $1::json)`, [JSON.stringify(rec.row)]);
          await db.query('RELEASE SAVEPOINT r');
        } catch (e) {
          throw bad(`line ${n} (${t}) was refused: ${e.message}`);
        }
        counts[t]++;
      } else if (rec?.t === 'file') {
        if (typeof rec.name !== 'string' || !SAFE_NAME.test(rec.name) || typeof rec.b64 !== 'string') throw bad(`line ${n} has an unsafe photo name`);
        await writeFile(path.join(config.uploadDir, rec.name), Buffer.from(rec.b64, 'base64'));
        files++;
      } else if (rec?.t !== 'meta') {
        throw bad(`line ${n} is not a known kind of record`);
      }
    }

    for (const t of TABLES) {
      if (PK[t]) continue;
      await db.query(`SELECT setval(pg_get_serial_sequence('${t}','id'), GREATEST(COALESCE(MAX(id),0),1), COALESCE(MAX(id),0) > 0) FROM ${t}`);
    }
  });
  return { counts, files };
}
