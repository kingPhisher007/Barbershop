// The hosted site: several shops on one server, kept apart.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { loadConfig } from '../src/config.js';
import { createPool, scopedPool } from '../src/db.js';
import { createPlatform } from '../src/platform/app.js';
import { migrateAll, schemaOf } from '../src/platform/shops.js';
import { seed } from '../scripts/demo-seed.js';
import { startPostgres } from './helpers.js';

const OWNER = 'owner-password-1';
const CSRF = { 'x-requested-with': 'barber-app' };
let db, pool, app, server, base, owner;
const shops = {};

async function call(method, path, { body, cookie, headers = {} } = {}) {
  const res = await fetch(base + path, { method, redirect: 'manual', headers: { ...CSRF, ...(body && { 'content-type': 'application/json' }), ...(cookie && { cookie }), ...headers }, body: body && JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, body: json, text, headers: res.headers, cookie: (res.headers.getSetCookie()[0] || '').split(';')[0], setCookie: res.headers.getSetCookie()[0] || '' };
}
const addShop = (over = {}) => call('POST', '/owner/api/shops', { cookie: owner, body: { name: 'Kojo Cuts', slug: 'kojo-cuts', admin_name: 'Kojo', admin_login: 'admin', ...over } });

before(async () => {
  db = await startPostgres();
  const config = loadConfig({ NODE_ENV: 'test', JWT_SECRET: 's'.repeat(40), BCRYPT_ROUNDS: '4', DATABASE_URL: db.url, OWNER_PASSWORD: OWNER, PUBLIC_URL: 'https://example.com', LOGIN_RATE_MAX: '1000', BOOKING_RATE_MAX: '1000' });
  pool = createPool(config);
  await migrateAll(pool);
  app = createPlatform(pool, config);
  server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { app.locals.shops.close(); server.closeAllConnections(); await new Promise((r) => server.close(r)); await pool.end(); await db.stop(); });

describe('owner', () => {
  it('needs the owner password and the CSRF header', async () => {
    assert.equal((await call('GET', '/owner/api/shops')).status, 401);
    assert.equal((await call('POST', '/owner/api/login', { body: { password: 'wrong-password' } })).status, 401);
    assert.equal((await call('POST', '/owner/api/login', { body: { password: OWNER }, headers: { 'x-requested-with': '' } })).status, 403);
    const r = await call('POST', '/owner/api/login', { body: { password: OWNER } });
    assert.equal(r.status, 200);
    assert.match(r.setCookie, /HttpOnly/);
    assert.match(r.setCookie, /Path=\/owner/);
    owner = r.cookie;
  });

  it('adds shops, each with its own link and first login', async () => {
    for (const [key, over] of [['a', {}], ['b', { name: "Ama's <Barbers>", slug: 'Amas' }]]) {
      const r = await addShop(over);
      assert.equal(r.status, 201, r.text);
      shops[key] = { ...r.body.shop, admin: r.body.admin };
    }
    assert.equal(shops.b.link, 'https://example.com/amas/');
    const list = (await call('GET', '/owner/api/shops', { cookie: owner })).body.shops;
    assert.deepEqual(list.map((s) => s.slug), ['amas', 'kojo-cuts']);
    assert.ok(!JSON.stringify(list).includes(shops.a.admin.password));
  });

  it('refuses taken, reserved and malformed link names, and leaves nothing behind', async () => {
    assert.equal((await addShop()).body.error.code, 'slug_taken');
    for (const slug of ['owner', 'api', 'a', 'has space', 'a--b', '-abc', 'x/../y', 'x"; DROP SCHEMA platform']) assert.equal((await addShop({ slug })).status, 400, slug);
    const n = await pool.query("SELECT count(*)::int n FROM information_schema.schemata WHERE schema_name LIKE 'shop\\_%'");
    assert.equal(n.rows[0].n, 2);
  });
});

describe('one shop cannot see or touch another', () => {
  let adminA, adminB, booked;
  before(async () => {
    for (const k of ['a', 'b']) await seed(scopedPool(pool, schemaOf(shops[k].id)), { password: 'test-password-123', rounds: 4 });
    const login = async (s) => call('POST', `/${s.slug}/api/auth/login`, { body: { login: 'kojo', password: 'test-password-123' } });
    const own = async (s) => call('POST', `/${s.slug}/api/auth/login`, { body: { login: s.admin.login, password: s.admin.password } });
    assert.equal((await login(shops.a)).status, 200);
    const a = await own(shops.a);
    const b = await own(shops.b);
    // the demo seed may reset nothing: the first admin keeps the password handed over
    assert.equal(a.status, 200, a.text);
    assert.match(a.setCookie, /Path=\/kojo-cuts;/);
    adminA = a.cookie; adminB = b.cookie;
  });

  it('a first password from one shop does not open another', async () => {
    assert.equal((await call('POST', '/amas/api/auth/login', { body: { login: 'admin', password: shops.a.admin.password } })).status, 401);
  });

  it('a session from one shop is refused by another, though ids and roles match', async () => {
    assert.equal((await call('GET', '/kojo-cuts/api/admin/staff', { cookie: adminA })).status, 200);
    assert.equal((await call('GET', '/amas/api/admin/staff', { cookie: adminA })).status, 401);
    assert.equal((await call('GET', '/owner/api/shops', { cookie: adminA })).status, 401);
  });

  it('bookings, links and customer tokens stay inside their shop', async () => {
    const sv = (await call('GET', '/kojo-cuts/api/services')).body.services[0].id;
    const br = (await call('GET', '/kojo-cuts/api/barbers')).body.barbers.find((x) => !x.is_walkin_chair).id;
    let r;
    for (let d = 1; d < 8 && r?.status !== 201; d++) {
      const date = new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
      const slot = (await call('GET', `/kojo-cuts/api/barbers/${br}/slots?date=${date}&service_id=${sv}`)).body.slots?.find((x) => x.available);
      if (slot) r = await call('POST', '/kojo-cuts/api/bookings', { body: { barber_id: br, service_id: sv, date, start_min: slot.start_min, name: 'Esi', phone: '0241234567' } });
    }
    assert.equal(r.status, 201, r.text);
    booked = r.body;
    assert.equal((await call('GET', `/kojo-cuts/api/bookings/${booked.manage_token}`)).status, 200);
    assert.equal((await call('GET', `/amas/api/bookings/${booked.manage_token}`)).status, 404);
    assert.equal((await call('GET', '/amas/api/me/bookings', { headers: { 'x-customer-token': booked.customer_token } })).status, 401);
    assert.equal((await call('GET', '/amas/api/clerk/incoming', { cookie: adminB })).body.incoming.length, 0);
    assert.equal((await call('GET', '/kojo-cuts/api/clerk/incoming', { cookie: adminA })).body.incoming.length, 1);
  });

  it('holds when many requests for both shops run at once on shared connections', async () => {
    await call('PUT', '/kojo-cuts/api/admin/settings', { cookie: adminA, body: { shop_name: 'Shop A' } });
    await call('PUT', '/amas/api/admin/settings', { cookie: adminB, body: { shop_name: 'Shop B' } });
    const got = await Promise.all(Array.from({ length: 80 }, (_, i) => call('GET', `/${i % 2 ? 'amas' : 'kojo-cuts'}/api/shop`)));
    got.forEach((r, i) => assert.equal(r.body.name, i % 2 ? 'Shop B' : 'Shop A'));
  });

  it('a backup holds only that shop', async () => {
    const get = async (id) => { const r = await fetch(`${base}/owner/api/shops/${id}/backup`, { headers: { cookie: owner } }); return gunzipSync(Buffer.from(await r.arrayBuffer())).toString(); };
    assert.match(await get(shops.a.id), /Esi/);
    assert.doesNotMatch(await get(shops.b.id), /Esi/);
  });

  it('nothing is created in the public schema, which Supabase exposes', async () => {
    assert.equal((await pool.query("SELECT 1 FROM information_schema.tables WHERE table_schema='public'")).rowCount, 0);
  });
});

describe('pages', () => {
  it('each shop gets its own page, name and phone app; names are escaped', async () => {
    await call('PUT', '/amas/api/admin/settings', { cookie: (await call('POST', '/amas/api/auth/login', { body: shops.b.admin })).cookie, body: { shop_name: '<b>"Ama"</b>' } });
    const p = await call('GET', '/amas/');
    assert.match(p.text, /data-base="\/amas"/);
    assert.match(p.text, /<title>&lt;b&gt;&quot;Ama&quot;/);
    assert.ok(!p.text.includes('<b>"Ama"'));
    const m = (await call('GET', '/amas/manifest.webmanifest')).body;
    assert.equal(m.scope, '/amas/');
    assert.equal((await call('GET', '/amas/sw.js')).headers.get('service-worker-allowed'), '/amas/');
    const r = await call('GET', '/amas');
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), '/amas/');
  });

  it('unknown shops are a plain 404, and the root does not list shops', async () => {
    assert.equal((await call('GET', '/nobody/')).status, 404);
    assert.equal((await call('GET', '/nobody/api/shop')).body.error.code, 'not_found');
    const home = await call('GET', '/');
    assert.equal(home.status, 200);
    assert.doesNotMatch(home.text, /amas|kojo/i);
    assert.equal((await call('GET', '/api/health')).body.db, true);
    assert.match((await call('GET', '/sw.js')).text, /unregister/);
  });
});

describe('switching off and locked-out admins', () => {
  it('a switched-off shop serves nothing, and comes back unchanged', async () => {
    assert.equal((await call('PUT', `/owner/api/shops/${shops.a.id}`, { cookie: owner, body: { active: false } })).status, 200);
    assert.equal((await call('GET', '/kojo-cuts/')).status, 503);
    assert.equal((await call('GET', '/kojo-cuts/api/shop')).body.error.code, 'shop_off');
    assert.equal((await call('GET', '/amas/api/shop')).status, 200);
    await call('PUT', `/owner/api/shops/${shops.a.id}`, { cookie: owner, body: { active: true } });
    assert.equal((await call('GET', '/kojo-cuts/api/shop')).body.name, 'Shop A');
  });

  it('a reset gives a new password and ends old sessions', async () => {
    const old = (await call('POST', '/kojo-cuts/api/auth/login', { body: shops.a.admin })).cookie;
    const r = await call('POST', `/owner/api/shops/${shops.a.id}/reset-admin`, { cookie: owner, body: { login: 'admin' } });
    assert.equal(r.status, 200, r.text);
    assert.equal((await call('GET', '/kojo-cuts/api/admin/staff', { cookie: old })).status, 401);
    assert.equal((await call('POST', '/kojo-cuts/api/auth/login', { body: shops.a.admin })).status, 401);
    assert.equal((await call('POST', '/kojo-cuts/api/auth/login', { body: r.body.admin })).status, 200);
    assert.equal((await call('POST', `/owner/api/shops/${shops.a.id}/reset-admin`, { cookie: owner, body: { login: 'kojo' } })).status, 404, 'admins only');
  });

  it('a restart updates every shop and keeps its data', async () => {
    assert.equal(await migrateAll(pool), 2);
    assert.equal((await call('GET', '/kojo-cuts/api/shop')).body.name, 'Shop A');
  });
});
