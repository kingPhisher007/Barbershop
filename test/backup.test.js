import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { startTestEnv } from './helpers.js';

let env;
let adminC, clerkC, kojoC, kojo, haircut;
const CSRF = { 'x-requested-with': 'barber-app' };
const as = (cookie, method, url, body) => env.api(method, url, { cookie, headers: CSRF, body });

async function download(cookie = adminC) {
  const res = await fetch(env.baseUrl + '/api/admin/backup', { headers: { cookie } });
  return { status: res.status, headers: res.headers, buf: Buffer.from(await res.arrayBuffer()) };
}
const restore = (buf, cookie = adminC) =>
  env.api('POST', '/api/admin/restore', { cookie, headers: { ...CSRF, 'content-type': 'application/gzip' }, raw: buf });
const count = async (t) => (await env.pool.query(`SELECT count(*)::int n FROM ${t}`)).rows[0].n;
const PHOTO = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('not-really-a-picture')]);
const savePhoto = () => env.pool.query("INSERT INTO photo_files (name, mime, bytes) VALUES ('kojo-test-photo.jpg','image/jpeg',$1)", [PHOTO]);

before(async () => {
  env = await startTestEnv();
  kojo = await env.barberId('kojo');
  haircut = (await env.api('GET', '/api/services')).body.services.find((s) => s.name === 'Haircut').id;
  [adminC, clerkC, kojoC] = await Promise.all(['admin', 'clerk', 'kojo'].map((l) => env.staffCookie(l)));
});
after(() => env.stop());
beforeEach(async () => {
  await env.reset();
  await env.pool.query('TRUNCATE audit_log RESTART IDENTITY');
  await env.pool.query('DELETE FROM portfolio');
  await env.pool.query('DELETE FROM photo_files');
});

const book = () => env.api('POST', '/api/bookings', {
  body: { barber_id: kojo, service_id: haircut, date: '2030-01-08', start_min: 540, name: 'Ama Owusu', phone: '0241234567' },
});

describe('backup download', () => {
  it('is admin only', async () => {
    assert.equal((await download(clerkC)).status, 403);
    assert.equal((await download(kojoC)).status, 403);
    assert.equal((await download('')).status, 401);
  });

  it('is a gzip of JSON lines with a format header, every table, and no secrets lost', async () => {
    await book();
    const r = await download();
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-disposition'), /attachment; filename="barber-backup-.*\.jsonl\.gz"/);
    const lines = gunzipSync(r.buf).toString().trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines[0].t, 'meta');
    assert.equal(lines[0].app, 'barber');
    assert.equal(typeof lines[0].format, 'number');
    const tables = new Set(lines.filter((l) => l.t === 'row').map((l) => l.table));
    for (const t of ['staff', 'barbers', 'services', 'customers', 'bookings', 'settings']) assert.ok(tables.has(t), t);
    assert.ok(lines.find((l) => l.table === 'staff').row.password_hash, 'password hashes are included');
  });

  it('includes uploaded photos', async () => {
    await savePhoto();
    await env.pool.query("INSERT INTO portfolio (barber_id, image_path, caption, sort) VALUES ($1,'kojo-test-photo.jpg','Fade',0)", [kojo]);
    const lines = gunzipSync((await download()).buf).toString().trim().split('\n').map((l) => JSON.parse(l));
    const f = lines.find((l) => l.t === 'file');
    assert.equal(f.name, 'kojo-test-photo.jpg');
    assert.ok(Buffer.from(f.b64, 'base64').equals(PHOTO));
  });
});

describe('restore', () => {
  it('is admin only and needs the CSRF header', async () => {
    const { buf } = await download();
    assert.equal((await restore(buf, clerkC)).status, 403);
    const noCsrf = await env.api('POST', '/api/admin/restore', { cookie: adminC, headers: { 'content-type': 'application/gzip' }, raw: buf });
    assert.equal(noCsrf.status, 403);
  });

  it('brings back deleted data, photos and settings, and fixes id counters', async () => {
    await savePhoto();
    await env.pool.query("INSERT INTO portfolio (barber_id, image_path, caption, sort) VALUES ($1,'kojo-test-photo.jpg','Fade',0)", [kojo]);
    await book();
    await as(adminC, 'PUT', '/api/admin/settings', { booking_mode: 'auto' });
    const { buf } = await download();

    await env.pool.query('TRUNCATE bookings, customers RESTART IDENTITY CASCADE');
    await env.pool.query('DELETE FROM portfolio');
    await as(adminC, 'PUT', '/api/admin/settings', { booking_mode: 'clerk' });
    await env.pool.query('DELETE FROM photo_files');

    const r = await restore(buf);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await count('bookings'), 1);
    assert.equal(await count('customers'), 1);
    assert.equal(await count('portfolio'), 1);
    assert.ok((await env.pool.query('SELECT bytes FROM photo_files')).rows[0].bytes.equals(PHOTO));
    assert.equal((await env.pool.query("SELECT value FROM settings WHERE key='booking_mode'")).rows[0].value, 'auto');
    // new rows after a restore must not collide with restored ids
    const again = await book().then(async () => env.api('POST', '/api/bookings', {
      body: { barber_id: kojo, service_id: haircut, date: '2030-01-08', start_min: 620, name: 'Kofi', phone: '0201112222' },
    }));
    assert.equal(again.status, 201, JSON.stringify(again.body));
  });

  it('is idempotent: restoring twice gives the same data', async () => {
    await book();
    const { buf } = await download();
    await restore(buf);
    const first = (await env.pool.query('SELECT * FROM bookings ORDER BY id')).rows;
    assert.equal((await restore(buf)).status, 200);
    assert.deepEqual((await env.pool.query('SELECT * FROM bookings ORDER BY id')).rows, first);
  });

  it('replaces what is there, so rows newer than the backup are gone', async () => {
    const { buf } = await download();
    await book();
    assert.equal(await count('bookings'), 1);
    await restore(buf);
    assert.equal(await count('bookings'), 0);
  });

  it('rejects junk and leaves the data untouched', async () => {
    await book();
    for (const bad of [Buffer.from('not gzip at all'), gzipSync('{"t":"meta"}\nnot json'), gzipSync(JSON.stringify({ t: 'meta', app: 'other', format: 1 }) + '\n'), gzipSync(JSON.stringify({ t: 'meta', app: 'barber', format: 999 }) + '\n')]) {
      const r = await restore(bad);
      assert.equal(r.status, 400, String(bad.slice(0, 20)));
    }
    assert.equal(await count('bookings'), 1);
  });

  it('rolls back completely when a row is bad', async () => {
    await book();
    const lines = gunzipSync((await download()).buf).toString().trim().split('\n');
    lines.push(JSON.stringify({ t: 'row', table: 'bookings', row: { id: 9999, customer_id: 424242 } }));
    const r = await restore(gzipSync(lines.join('\n') + '\n'));
    assert.equal(r.status, 400);
    assert.equal(await count('bookings'), 1);
  });

  it('ignores unknown tables and refuses photo names that are not plain file names', async () => {
    const lines = gunzipSync((await download()).buf).toString().trim().split('\n');
    lines.push(JSON.stringify({ t: 'file', name: '../evil.txt', b64: Buffer.from('x').toString('base64') }));
    const r = await restore(gzipSync(lines.join('\n') + '\n'));
    assert.equal(r.status, 400);
    assert.equal(await count('photo_files'), 0);
    const lines3 = [...lines.slice(0, -1), JSON.stringify({ t: 'file', name: 'page.jpg', b64: Buffer.from('<html><script>').toString('base64') })];
    assert.equal((await restore(gzipSync(lines3.join('\n') + '\n'))).status, 400, 'only real images are restored');
    const lines2 = gunzipSync((await download()).buf).toString().trim().split('\n');
    lines2.push(JSON.stringify({ t: 'row', table: 'pg_user', row: { x: 1 } }));
    assert.equal((await restore(gzipSync(lines2.join('\n') + '\n'))).status, 400);
  });

  it('fills columns an older backup does not have with their defaults', async () => {
    const lines = gunzipSync((await download()).buf).toString().trim().split('\n').map((l) => JSON.parse(l));
    for (const l of lines) if (l.table === 'barbers') { delete l.row.can_edit_hours; delete l.row.can_edit_profile; }
    const r = await restore(gzipSync(lines.map((l) => JSON.stringify(l)).join('\n') + '\n'));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const b = (await env.pool.query('SELECT can_edit_hours, can_edit_profile FROM barbers LIMIT 1')).rows[0];
    assert.equal(b.can_edit_hours, false);
    assert.equal(b.can_edit_profile, true);
  });
});

describe('coverage', () => {
  it('lists every table in the database, so nothing is left out of a backup', async () => {
    const { FILES_TABLE, TABLES } = await import('../src/services/backup.js');
    const q = await env.pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type='BASE TABLE'");
    assert.deepEqual(q.rows.map((r) => r.table_name).sort(), [...TABLES, FILES_TABLE].sort());
  });
});

describe('backup status and history', () => {
  it('says a backup is due until one is downloaded, then not', async () => {
    const s0 = (await as(adminC, 'GET', '/api/admin/backup/status')).body;
    assert.equal(s0.due, true);
    assert.equal(s0.last_backup_at, null);
    await download();
    const s1 = (await as(adminC, 'GET', '/api/admin/backup/status')).body;
    assert.equal(s1.due, false);
    assert.ok(s1.last_backup_at);
    assert.equal((await as(clerkC, 'GET', '/api/admin/backup/status')).status, 403);
  });

  it('writes a history line for a download and a restore', async () => {
    const { buf } = await download();
    await restore(buf);
    const a = (await env.pool.query("SELECT action FROM audit_log WHERE action IN ('backup_download','backup_restore') ORDER BY id")).rows.map((x) => x.action);
    assert.deepEqual(a, ['backup_download', 'backup_restore']);
  });
});
