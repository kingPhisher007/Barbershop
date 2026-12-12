import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { startTestEnv } from './helpers.js';

let env;
let kojo, yaw, sam;
let haircut;
let kojoC, yawC, clerkC, adminC; // session cookies
const TODAY = '2030-01-07'; // clock: Monday 08:00
const TUE = '2030-01-08';
const CSRF = { 'x-requested-with': 'barber-app' };

const book = (over = {}) =>
  env.api('POST', '/api/bookings', {
    body: { barber_id: kojo, service_id: haircut, date: TUE, start_min: 540, name: 'Ama Owusu', phone: '0241234567', ...over },
  });
const as = (cookie, method, url, body) => env.api(method, url, { cookie, headers: CSRF, body });
const alertsFor = async (template) => (await env.pool.query('SELECT * FROM alerts_log WHERE template=$1 ORDER BY id', [template])).rows;

// 12+ byte payloads that start with real image signatures
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
const upload = (cookie, bytes, { filename = 'cut.png', type = 'image/png', caption } = {}) => {
  const fd = new FormData();
  fd.append('image', new Blob([bytes], { type }), filename);
  if (caption !== undefined) fd.append('caption', caption);
  return fetch(`${env.baseUrl}/api/barber/portfolio`, { method: 'POST', headers: { cookie, ...CSRF }, body: fd }).then(async (r) => ({
    status: r.status,
    body: await r.json().catch(() => null),
  }));
};

before(async () => {
  env = await startTestEnv();
  [kojo, yaw, sam] = await Promise.all(['kojo', 'yaw', 'sam'].map((l) => env.barberId(l)));
  haircut = (await env.api('GET', '/api/services')).body.services.find((s) => s.name === 'Haircut').id;
  [kojoC, yawC, clerkC, adminC] = await Promise.all(['kojo', 'yaw', 'clerk', 'admin'].map((l) => env.staffCookie(l)));
});
after(() => env.stop());
beforeEach(async () => {
  await env.reset();
  env.setNow('2030-01-07T08:00:00Z');
});

describe('auth', () => {
  it('logs in, sets an httpOnly SameSite=Lax cookie, and /me works with it', async () => {
    const r = await env.api('POST', '/api/auth/login', { body: { login: 'Kojo', password: env.seedPassword } });
    assert.equal(r.status, 200);
    assert.equal(r.body.user.role, 'barber');
    assert.equal(r.body.user.barber_id, kojo);
    const setCookie = r.headers.get('set-cookie');
    assert.match(setCookie, /barber_session=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    assert.doesNotMatch(r.body.user.login + JSON.stringify(r.body), /password/);
    const me = await env.api('GET', '/api/auth/me', { cookie: setCookie.split(';')[0] });
    assert.equal(me.status, 200);
    assert.equal(me.body.user.login, 'kojo');
  });

  it('wrong password and unknown login look identical', async () => {
    const a = await env.api('POST', '/api/auth/login', { body: { login: 'kojo', password: 'nope-nope-nope' } });
    const b = await env.api('POST', '/api/auth/login', { body: { login: 'ghost', password: 'nope-nope-nope' } });
    assert.equal(a.status, 401);
    assert.equal(b.status, 401);
    assert.deepEqual(a.body, b.body);
    assert.equal((await env.api('POST', '/api/auth/login', { body: { login: 'kojo' } })).status, 400);
  });

  it('a deactivated account cannot log in and its old session stops working at once', async () => {
    const created = await as(adminC, 'POST', '/api/admin/staff', { role: 'clerk', name: 'Temp Clerk', login: 'temp1', password: 'a-long-password-1' });
    assert.equal(created.status, 201);
    const login = await env.api('POST', '/api/auth/login', { body: { login: 'temp1', password: 'a-long-password-1' } });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    assert.equal((await env.api('GET', '/api/clerk/board', { cookie })).status, 200);
    const off = await as(adminC, 'PUT', `/api/admin/staff/${created.body.staff.id}`, { active: false });
    assert.equal(off.status, 200);
    assert.equal((await env.api('GET', '/api/clerk/board', { cookie })).status, 401);
    const again = await env.api('POST', '/api/auth/login', { body: { login: 'temp1', password: 'a-long-password-1' } });
    assert.equal(again.status, 401);
  });

  it('logout and change-password need the CSRF header; a changed password ends other sessions', async () => {
    // a dedicated account, so the shared pre-signed cookies of the seeded staff stay valid for the other tests
    const mk = await as(adminC, 'POST', '/api/admin/staff', { role: 'clerk', name: 'Pw Tester', login: 'pwtester', password: env.seedPassword });
    assert.equal(mk.status, 201);
    const login = (pw) => env.api('POST', '/api/auth/login', { body: { login: 'pwtester', password: pw } });
    const first = (await login(env.seedPassword)).headers.get('set-cookie').split(';')[0];
    const noCsrf = await env.api('POST', '/api/auth/logout', { cookie: first });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.body.error.code, 'csrf_required');
    assert.equal((await as(first, 'POST', '/api/auth/logout')).status, 200);

    const sess = (await login(env.seedPassword)).headers.get('set-cookie').split(';')[0];
    const other = (await login(env.seedPassword)).headers.get('set-cookie').split(';')[0];
    assert.equal((await as(sess, 'POST', '/api/auth/change-password', { current_password: 'wrong-wrong-wrong', new_password: 'brand-new-pass-1' })).status, 403);
    assert.equal((await as(sess, 'POST', '/api/auth/change-password', { current_password: env.seedPassword, new_password: 'short' })).status, 400);
    assert.equal((await as(sess, 'POST', '/api/auth/change-password', { current_password: env.seedPassword, new_password: env.seedPassword })).status, 400);
    const ok = await as(sess, 'POST', '/api/auth/change-password', { current_password: env.seedPassword, new_password: 'brand-new-pass-1' });
    assert.equal(ok.status, 200);
    // the cookie granted by the change works at once, even in the same second; every older session is dead
    const fresh = ok.headers.get('set-cookie').split(';')[0];
    assert.equal((await env.api('GET', '/api/auth/me', { cookie: fresh })).status, 200);
    assert.equal((await env.api('GET', '/api/auth/me', { cookie: other })).status, 401);
    assert.equal((await env.api('GET', '/api/auth/me', { cookie: sess })).status, 401);
    assert.equal((await login(env.seedPassword)).status, 401);
    assert.equal((await login('brand-new-pass-1')).status, 200);
  });

  it('login is rate limited per client', async () => {
    // a second app on the same database with a tight limit (the shared one is set high for the other tests)
    const config = { ...env.config, loginRateMax: 3 };
    const app = createApp(env.pool, config, { now: () => new Date('2030-01-07T08:00:00Z') });
    const server = await new Promise((resolve) => { const sv = app.listen(0, '127.0.0.1', () => resolve(sv)); });
    try {
      const url = `http://127.0.0.1:${server.address().port}/api/auth/login`;
      const attempt = () => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'kojo', password: 'bad-bad-bad-bad' }) });
      const statuses = [];
      for (let i = 0; i < 5; i++) statuses.push((await attempt()).status);
      assert.deepEqual(statuses, [401, 401, 401, 429, 429]);
      const limited = await (await attempt()).json();
      assert.equal(limited.error.code, 'rate_limited');
    } finally {
      app.locals.ctx.events.close();
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    }
  });
});

describe('staff app page', () => {
  it('/staff and /staff/* serve the staff page; other paths still serve the customer site', async () => {
    const get = async (p) => { const r = await fetch(env.baseUrl + p); return { status: r.status, text: await r.text() }; };
    for (const p of ['/staff', '/staff/login', '/staff/clerk']) {
      const r = await get(p);
      assert.equal(r.status, 200);
      assert.match(r.text, /staff\.js|data-app="staff"/, p);
    }
    assert.doesNotMatch((await get('/book')).text, /data-app="staff"/);
  });
});

describe('guards', () => {
  it('staff routes need a session, the CSRF header on writes, and the right role', async () => {
    assert.equal((await env.api('GET', '/api/barber/bookings')).status, 401);
    assert.equal((await env.api('GET', '/api/clerk/board')).status, 401);
    assert.equal((await env.api('GET', '/api/admin/staff')).status, 401);
    assert.equal((await env.api('GET', '/api/events')).status, 401);
    // tampered cookie
    assert.equal((await env.api('GET', '/api/barber/bookings', { cookie: `${kojoC}x` })).status, 401);
    // CSRF
    const r = await env.api('POST', '/api/clerk/walkins', { cookie: clerkC, body: { name: 'Walk' } });
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, 'csrf_required');
    // roles
    assert.equal((await as(kojoC, 'GET', '/api/clerk/board')).status, 403);
    assert.equal((await as(clerkC, 'GET', '/api/barber/bookings')).status, 403);
    assert.equal((await as(clerkC, 'GET', '/api/admin/staff')).status, 403);
    assert.equal((await as(kojoC, 'GET', '/api/admin/staff')).status, 403);
  });
});

describe('barber: bookings', () => {
  it('lists own bookings for a date, with customer phone', async () => {
    await book();
    await book({ barber_id: yaw, start_min: 600 });
    const r = await as(kojoC, 'GET', `/api/barber/bookings?date=${TUE}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.bookings.length, 1);
    assert.equal(r.body.bookings[0].customer.phone, '+233241234567');
    assert.equal(r.body.bookings[0].status, 'requested');
    assert.equal((await as(kojoC, 'GET', '/api/barber/bookings?date=2030-02-30')).status, 400);
  });

  it('requests lists every waiting request from today on, across days, for this barber only', async () => {
    const a = await book({ date: TODAY, start_min: 540 });
    const b = await book({ date: '2030-01-09', start_min: 540, phone: '0242222222' });
    await book({ barber_id: yaw, date: TUE, start_min: 540, phone: '0243333333' });
    await as(kojoC, 'POST', `/api/barber/bookings/${b.body.booking.id}/confirm`); // decided: no longer a request
    const c = await book({ date: '2030-01-10', start_min: 575 + 35, phone: '0244444444' });
    const r = await as(kojoC, 'GET', '/api/barber/requests');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.requests.map((x) => x.id), [a.body.booking.id, c.body.booking.id]);
    assert.equal(r.body.requests[0].customer.phone, '+233241234567');
    assert.equal((await as(yawC, 'GET', '/api/barber/requests')).body.requests.length, 1);
    assert.equal((await env.api('GET', '/api/barber/requests')).status, 401);
    assert.equal((await as(clerkC, 'GET', '/api/barber/requests')).status, 403);
    env.setNow('2030-01-08T08:00:00Z'); // the request for "today" is now in the past
    assert.deepEqual((await as(kojoC, 'GET', '/api/barber/requests')).body.requests.map((x) => x.id), [c.body.booking.id]);
  });

  it('confirm alerts the customer; a second decision is a 409', async () => {
    const b = await book();
    const id = b.body.booking.id;
    const c = await as(kojoC, 'POST', `/api/barber/bookings/${id}/confirm`);
    assert.equal(c.status, 200);
    assert.equal(c.body.booking.status, 'confirmed');
    const log = await alertsFor('booking_confirmed');
    assert.equal(log.length, 1);
    assert.equal(log[0].to_phone, '+233241234567');
    const again = await as(kojoC, 'POST', `/api/barber/bookings/${id}/decline`);
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'invalid_state');
  });

  it('decline frees the slot and alerts the customer', async () => {
    const b = await book();
    assert.equal((await as(kojoC, 'POST', `/api/barber/bookings/${b.body.booking.id}/decline`)).status, 200);
    assert.equal((await alertsFor('booking_declined')).length, 1);
    assert.equal((await book()).status, 201, 'same slot can be booked again');
  });

  it('a barber cannot see or touch another barber\'s booking (looks like 404)', async () => {
    const b = await book(); // kojo's
    const id = b.body.booking.id;
    assert.equal((await as(yawC, 'POST', `/api/barber/bookings/${id}/confirm`)).status, 404);
    assert.equal((await as(yawC, 'POST', `/api/barber/bookings/${id}/decline`)).status, 404);
    const st = await env.pool.query('SELECT status FROM bookings WHERE id=$1', [id]);
    assert.equal(st.rows[0].status, 'requested');
    assert.equal((await as(yawC, 'GET', `/api/barber/bookings?date=${TUE}`)).body.bookings.length, 0);
    assert.equal((await as(kojoC, 'POST', '/api/barber/bookings/abc/confirm')).status, 400);
  });

  it('concurrent confirm and decline: exactly one wins', async () => {
    const b = await book();
    const id = b.body.booking.id;
    const rs = await Promise.all([
      as(kojoC, 'POST', `/api/barber/bookings/${id}/confirm`),
      as(kojoC, 'POST', `/api/barber/bookings/${id}/decline`),
    ]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
  });
});

describe('barber: profile, hours, time off', () => {
  it('updates profile fields and validates them', async () => {
    const ok = await as(kojoC, 'PUT', '/api/barber/profile', { bio: 'Ten years of fades.', avg_cut_min: 45, buffer_min: 10 });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.barber.avg_cut_min, 45);
    // public availability reflects the new average (slot step)
    const slots = await env.api('GET', `/api/barbers/${kojo}/slots?date=${TUE}&service_id=${haircut}`);
    assert.equal(slots.body.step_min, 45);
    for (const bad of [{ avg_cut_min: 5 }, { avg_cut_min: 500 }, { avg_cut_min: 'x' }, { buffer_min: -1 }, { display_name: 'K' }, { public_phone: '123' }, { is_walkin_chair: true }, {}]) {
      assert.equal((await as(kojoC, 'PUT', '/api/barber/profile', bad)).status, 400, JSON.stringify(bad));
    }
    await as(kojoC, 'PUT', '/api/barber/profile', { avg_cut_min: 35, buffer_min: 5 });
  });

  it('replaces the whole week of hours; rejects overlaps and bad ranges', async () => {
    const week = [
      { weekday: 1, start_min: 600, end_min: 780 },
      { weekday: 1, start_min: 840, end_min: 1020 },
    ];
    const ok = await as(yawC, 'PUT', '/api/barber/hours', { hours: week });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.hours.length, 2);
    assert.equal(ok.body.hours[1].start_label, '2:00 PM');
    const profile = await as(yawC, 'GET', '/api/barber/profile');
    assert.equal(profile.body.hours.length, 2);
    for (const hours of [
      [{ weekday: 1, start_min: 600, end_min: 700 }, { weekday: 1, start_min: 650, end_min: 800 }],
      [{ weekday: 7, start_min: 600, end_min: 700 }],
      [{ weekday: 1, start_min: 700, end_min: 600 }],
      'monday',
    ]) {
      assert.equal((await as(yawC, 'PUT', '/api/barber/hours', { hours })).status, 400, JSON.stringify(hours));
    }
    assert.equal((await as(yawC, 'GET', '/api/barber/profile')).body.hours.length, 2, 'failed updates change nothing');
    // empty array = closed all week; restore the normal week afterwards
    assert.equal((await as(yawC, 'PUT', '/api/barber/hours', { hours: [] })).status, 200);
    const normal = [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_min: 540, end_min: 1080 }));
    assert.equal((await as(yawC, 'PUT', '/api/barber/hours', { hours: normal })).status, 200);
  });

  it('time off closes the day and reports open bookings; delete is scoped to the owner', async () => {
    await book({ date: '2030-01-09', start_min: 540 });
    const r = await as(kojoC, 'POST', '/api/barber/time-off', { date: '2030-01-09', reason: 'Family event' });
    assert.equal(r.status, 201);
    assert.equal(Number(r.body.open_bookings_that_day), 1);
    const slots = await env.api('GET', `/api/barbers/${kojo}/slots?date=2030-01-09&service_id=${haircut}`);
    assert.deepEqual(slots.body.slots, []);
    assert.equal((await as(kojoC, 'POST', '/api/barber/time-off', { date: '2029-12-01' })).status, 400);
    assert.equal((await as(kojoC, 'POST', '/api/barber/time-off', { date: 'tomorrow' })).status, 400);
    const id = r.body.time_off.id;
    assert.equal((await as(yawC, 'DELETE', `/api/barber/time-off/${id}`)).status, 404);
    assert.equal((await as(kojoC, 'DELETE', `/api/barber/time-off/${id}`)).status, 200);
    assert.equal((await as(kojoC, 'DELETE', `/api/barber/time-off/${id}`)).status, 404);
  });
});

describe('barber: portfolio upload', () => {
  it('accepts a real image, stores it under a random server name, shows it publicly', async () => {
    const r = await upload(kojoC, PNG, { filename: '../../evil name.png', caption: 'Skin fade' });
    assert.equal(r.status, 201);
    assert.match(r.body.photo.url, /^\/uploads\/[0-9a-f]{32}\.png$/);
    assert.equal(r.body.photo.caption, 'Skin fade');
    const file = await fetch(env.baseUrl + r.body.photo.url);
    assert.equal(file.status, 200);
    const pub = await env.api('GET', `/api/barbers/${kojo}`);
    assert.equal(pub.body.portfolio.length, 1);
    assert.equal((await as(yawC, 'DELETE', `/api/barber/portfolio/${r.body.photo.id}`)).status, 404);
    assert.equal((await as(kojoC, 'DELETE', `/api/barber/portfolio/${r.body.photo.id}`)).status, 200);
    assert.equal((await fetch(env.baseUrl + r.body.photo.url)).status, 404, 'file removed');
  });

  it('identifies images by magic bytes, not by name or declared type', async () => {
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    const fake = await upload(kojoC, html, { filename: 'shell.png', type: 'image/png' });
    assert.equal(fake.status, 415);
    const gif = await upload(kojoC, Buffer.from('GIF89a' + 'x'.repeat(40)), { filename: 'a.gif', type: 'image/gif' });
    assert.equal(gif.status, 415);
    // a real JPEG uploaded with a wrong name/type is stored with the true extension
    const jpg = await upload(kojoC, JPG, { filename: 'x.txt', type: 'text/plain' });
    assert.equal(jpg.status, 201);
    assert.match(jpg.body.photo.url, /\.jpg$/);
    await as(kojoC, 'DELETE', `/api/barber/portfolio/${jpg.body.photo.id}`);
  });

  it('rejects files over 5 MB, missing files, and enforces CSRF + auth', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]);
    assert.equal((await upload(kojoC, big)).status, 413);
    const empty = await fetch(`${env.baseUrl}/api/barber/portfolio`, { method: 'POST', headers: { cookie: kojoC, ...CSRF, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(empty.status, 400);
    const noCsrf = new FormData();
    noCsrf.append('image', new Blob([PNG]), 'a.png');
    assert.equal((await fetch(`${env.baseUrl}/api/barber/portfolio`, { method: 'POST', headers: { cookie: kojoC }, body: noCsrf })).status, 403);
    assert.equal((await upload('', PNG)).status, 401);
    assert.equal(readdirSync(env.config.uploadDir).filter((f) => !f.startsWith('.')).length, 0, 'rejected uploads leave no files');
  });
});

describe('clerk: board, walk-ins, next', () => {
  async function confirmedToday(name, phone, start_min, barber_id = kojo, cookie = kojoC) {
    const b = await book({ date: TODAY, start_min, name, phone, barber_id });
    assert.equal(b.status, 201, JSON.stringify(b.body));
    assert.equal((await as(cookie, 'POST', `/api/barber/bookings/${b.body.booking.id}/confirm`)).status, 200);
    return b.body.booking.id;
  }

  it('board shows each barber with in-chair and ordered waiting list (bookings by time, walk-ins by arrival)', async () => {
    await confirmedToday('Early', '0241111111', 540);
    await confirmedToday('Late', '0242222222', 680);
    const w = await as(clerkC, 'POST', '/api/clerk/walkins', { name: 'Walk Kofi', barber_id: kojo });
    assert.equal(w.status, 201);
    const board = await as(clerkC, 'GET', '/api/clerk/board');
    assert.equal(board.status, 200);
    assert.equal(board.body.barbers.length, 4);
    const k = board.body.barbers.find((b) => b.barber.id === kojo);
    // clock is 08:00 => walk-in arrival key 480 sorts before both bookings
    assert.deepEqual(k.waiting.map((e) => e.name), ['Walk Kofi', 'Early', 'Late']);
    assert.equal(k.in_chair.length, 0);
    assert.equal(k.next_up.name, 'Walk Kofi');
  });

  it('a walk-in with no barber goes to the walk-in chair; unknown barber 404; bad input 400', async () => {
    const w = await as(clerkC, 'POST', '/api/clerk/walkins', { name: 'Kwabena', phone: '0249999999' });
    assert.equal(w.status, 201);
    assert.equal(w.body.queue.barber.id, sam);
    assert.equal(w.body.position, 1);
    assert.equal((await as(clerkC, 'POST', '/api/clerk/walkins', { name: 'X', barber_id: 99999 })).status, 404);
    assert.equal((await as(clerkC, 'POST', '/api/clerk/walkins', { name: '' })).status, 400);
    assert.equal((await as(clerkC, 'POST', '/api/clerk/walkins', { name: 'Y', phone: '12' })).status, 400);
    await env.pool.query('UPDATE barbers SET is_walkin_chair=FALSE');
    const none = await as(clerkC, 'POST', '/api/clerk/walkins', { name: 'Z' });
    assert.equal(none.status, 409);
    assert.equal(none.body.error.code, 'no_walkin_chair');
    await env.pool.query('UPDATE barbers SET is_walkin_chair=TRUE WHERE id=$1', [sam]);
  });

  it('next: completes the chair, promotes the first, alerts the one after', async () => {
    const a = await confirmedToday('Ama', '0241234567', 540);
    const b = await confirmedToday('Kofi', '0242345678', 610);
    const c = await confirmedToday('Esi', '0243456789', 680);

    const n1 = await as(clerkC, 'POST', `/api/clerk/barbers/${kojo}/next`);
    assert.equal(n1.status, 200);
    assert.deepEqual(n1.body.completed, []);
    assert.equal(n1.body.now_in_chair.id, a);
    assert.equal(n1.body.alerted_next.id, b);
    assert.equal(n1.body.alerted_next.alerted, true);
    let log = await alertsFor('you_are_next');
    assert.deepEqual(log.map((l) => l.to_phone), ['+233242345678']);

    const n2 = await as(clerkC, 'POST', `/api/clerk/barbers/${kojo}/next`);
    assert.equal(n2.body.completed[0].id, a);
    assert.equal(n2.body.now_in_chair.id, b);
    assert.equal(n2.body.alerted_next.id, c);
    log = await alertsFor('you_are_next');
    assert.deepEqual(log.map((l) => l.to_phone), ['+233242345678', '+233243456789']);

    const n3 = await as(clerkC, 'POST', `/api/clerk/barbers/${kojo}/next`);
    assert.equal(n3.body.now_in_chair.id, c);
    assert.equal(n3.body.alerted_next, null);

    const n4 = await as(clerkC, 'POST', `/api/clerk/barbers/${kojo}/next`);
    assert.equal(n4.body.now_in_chair, null);
    assert.equal(n4.body.completed[0].id, c);

    const statuses = await env.pool.query('SELECT id, status FROM bookings ORDER BY id');
    assert.ok(statuses.rows.every((r) => r.status === 'done'));
    // each customer was alerted at most once
    assert.equal((await alertsFor('you_are_next')).length, 2);
  });

  it('next also works through walk-ins, and a walk-in without a phone is skipped quietly', async () => {
    await as(clerkC, 'POST', '/api/clerk/walkins', { name: 'W1', phone: '0241111111', barber_id: sam });
    await as(clerkC, 'POST', '/api/clerk/walkins', { name: 'W2', barber_id: sam });
    const n1 = await as(clerkC, 'POST', `/api/clerk/barbers/${sam}/next`);
    assert.equal(n1.body.now_in_chair.name, 'W1');
    assert.equal(n1.body.alerted_next.name, 'W2');
    assert.equal(n1.body.alerted_next.alerted, false);
    const n2 = await as(clerkC, 'POST', `/api/clerk/barbers/${sam}/next`);
    assert.equal(n2.body.completed[0].name, 'W1');
    assert.equal(n2.body.now_in_chair.name, 'W2');
    const w = await env.pool.query('SELECT name, status FROM walkins ORDER BY id');
    assert.deepEqual(w.rows.map((r) => r.status), ['done', 'in_chair']);
  });

  it('expected_in_chair guards against a stale board or a double tap', async () => {
    const a = await confirmedToday('Ama', '0241234567', 540);
    await confirmedToday('Kofi', '0242345678', 610);
    const stale = await as(clerkC, 'POST', `/api/clerk/barbers/${kojo}/next`, { expected_in_chair: { kind: 'booking', id: a } });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.code, 'stale_queue');
    assert.equal((await as(clerkC, 'POST', `/api/clerk/barbers/${kojo}/next`, { expected_in_chair: null })).status, 200);
    // double tap with the same expectation: second loses
    const rs = await Promise.all([1, 2].map(() => as(clerkC, 'POST', `/api/clerk/barbers/${kojo}/next`, { expected_in_chair: { kind: 'booking', id: a } })));
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
    assert.equal((await as(clerkC, 'POST', `/api/clerk/barbers/${kojo}/next`, { expected_in_chair: { kind: 'robot', id: 1 } })).status, 400);
    assert.equal((await as(clerkC, 'POST', '/api/clerk/barbers/99999/next')).status, 404);
  });

  it('admins can run the queue too', async () => {
    assert.equal((await as(adminC, 'GET', '/api/clerk/board')).status, 200);
  });

  it('manual status changes follow the allowed transitions', async () => {
    const a = await confirmedToday('Ama', '0241234567', 540);
    const b = await confirmedToday('Kofi', '0242345678', 610);
    const set = (id, status) => as(clerkC, 'POST', `/api/clerk/bookings/${id}/status`, { status });
    assert.equal((await set(a, 'done')).status, 409, 'cannot finish someone not in the chair');
    assert.equal((await set(a, 'in_chair')).status, 200);
    const busy = await set(b, 'in_chair');
    assert.equal(busy.status, 409);
    assert.equal(busy.body.error.code, 'chair_occupied');
    assert.equal((await set(a, 'done')).status, 200);
    assert.equal((await set(b, 'no_show')).status, 200);
    assert.equal((await set(b, 'in_chair')).status, 409);
    assert.equal((await set(b, 'cancelled')).status, 400);
    assert.equal((await set(99999, 'done')).status, 404);
    // a booking for tomorrow cannot be put in the chair today
    const t = await book({ date: TUE, start_min: 610, phone: '0245555555' });
    await as(kojoC, 'POST', `/api/barber/bookings/${t.body.booking.id}/confirm`);
    assert.equal((await set(t.body.booking.id, 'in_chair')).status, 409);
  });

  it('walk-in status: left or done only from the right state', async () => {
    const w = await as(clerkC, 'POST', '/api/clerk/walkins', { name: 'W', barber_id: sam });
    const id = w.body.walkin.id;
    const set = (status) => as(clerkC, 'POST', `/api/clerk/walkins/${id}/status`, { status });
    assert.equal((await set('done')).status, 409, 'waiting cannot be done');
    assert.equal((await set('left')).status, 200);
    assert.equal((await set('left')).status, 409);
    assert.equal((await set('waiting')).status, 400);
    assert.equal((await as(clerkC, 'POST', '/api/clerk/walkins/99999/status', { status: 'left' })).status, 404);
    const board = await as(clerkC, 'GET', '/api/clerk/board');
    assert.equal(board.body.barbers.find((x) => x.barber.id === sam).waiting.length, 0);
  });

  it('the customer\'s public booking page reflects the live queue', async () => {
    await confirmedToday('Ama', '0241234567', 540);
    const b = await book({ date: TODAY, start_min: 610, name: 'Kofi', phone: '0242345678' });
    await as(kojoC, 'POST', `/api/barber/bookings/${b.body.booking.id}/confirm`);
    await as(clerkC, 'POST', `/api/clerk/barbers/${kojo}/next`); // Ama now in chair
    const view = await env.api('GET', `/api/bookings/${b.body.manage_token}`);
    assert.equal(view.body.booking.ahead, 1);
  });
});

describe('admin', () => {
  it('creates a barber (with the barbers row), who can then log in and appears publicly', async () => {
    const r = await as(adminC, 'POST', '/api/admin/staff', {
      role: 'barber', name: 'Nii Armah', login: 'Nii', phone: '0200000077', password: 'nii-secret-pass-1', specialty: 'Locs', avg_cut_min: 50,
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.staff.login, 'nii');
    assert.equal(r.body.staff.barber.avg_cut_min, 50);
    assert.equal(r.body.staff.phone, '+233200000077');
    assert.equal(JSON.stringify(r.body).includes('password'), false);
    const pub = await env.api('GET', '/api/barbers');
    assert.ok(pub.body.barbers.find((b) => b.display_name === 'Nii Armah'));
    const login = await env.api('POST', '/api/auth/login', { body: { login: 'nii', password: 'nii-secret-pass-1' } });
    assert.equal(login.status, 200);
    assert.ok(login.body.user.barber_id);
    // no hours yet, so nothing is bookable until the barber sets them
    const slots = await env.api('GET', `/api/barbers/${login.body.user.barber_id}/slots?date=${TUE}&service_id=${haircut}`);
    assert.deepEqual(slots.body.slots, []);
  });

  it('validates staff input and rejects duplicate logins', async () => {
    const ok = { role: 'clerk', name: 'Abena', login: 'abena', password: 'abena-pass-123' };
    assert.equal((await as(adminC, 'POST', '/api/admin/staff', ok)).status, 201);
    const dup = await as(adminC, 'POST', '/api/admin/staff', ok);
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, 'login_taken');
    for (const bad of [
      { ...ok, login: 'x1', role: 'boss' },
      { ...ok, login: 'ab' },
      { ...ok, login: 'has space' },
      { ...ok, login: 'newone', password: 'short' },
      { ...ok, login: 'newtwo', avg_cut_min: 30 }, // barber-only field on a clerk
      { ...ok, login: 'newthree', is_admin: true },
    ]) {
      assert.equal((await as(adminC, 'POST', '/api/admin/staff', bad)).status, 400, JSON.stringify(bad));
    }
  });

  it('password reset ends the old sessions; you cannot deactivate yourself or the last admin', async () => {
    const abena = (await env.pool.query("SELECT id FROM staff WHERE login='abena'")).rows[0].id;
    const login = await env.api('POST', '/api/auth/login', { body: { login: 'abena', password: 'abena-pass-123' } });
    const old = login.headers.get('set-cookie').split(';')[0];
    assert.equal((await as(adminC, 'PUT', `/api/admin/staff/${abena}`, { password: 'abena-new-pass-9' })).status, 200);
    assert.equal((await env.api('GET', '/api/auth/me', { cookie: old })).status, 401);
    assert.equal((await env.api('POST', '/api/auth/login', { body: { login: 'abena', password: 'abena-new-pass-9' } })).status, 200);

    const adminId = (await env.pool.query("SELECT id FROM staff WHERE login='admin'")).rows[0].id;
    const self = await as(adminC, 'PUT', `/api/admin/staff/${adminId}`, { active: false });
    assert.equal(self.status, 409);
    assert.equal(self.body.error.code, 'cannot_deactivate_self');
    assert.equal((await as(adminC, 'PUT', '/api/admin/staff/99999', { name: 'Nobody' })).status, 404);
    assert.equal((await as(adminC, 'PUT', `/api/admin/staff/${abena}`, { role: 'admin' })).status, 400, 'role cannot be changed');
    assert.equal((await as(adminC, 'PUT', `/api/admin/staff/${abena}`, {})).status, 400);
  });

  it('deactivating a barber hides them from the public site and drops the walk-in flag', async () => {
    const nii = (await env.pool.query("SELECT s.id, b.id AS bid FROM staff s JOIN barbers b ON b.staff_id=s.id WHERE s.login='nii'")).rows[0];
    assert.equal((await as(adminC, 'PUT', `/api/admin/staff/${nii.id}`, { active: false })).status, 200);
    assert.equal((await env.api('GET', '/api/barbers')).body.barbers.find((b) => b.id === nii.bid), undefined);
    assert.equal((await env.api('GET', `/api/barbers/${nii.bid}`)).status, 404);
    assert.equal((await as(adminC, 'PUT', `/api/admin/staff/${nii.id}`, { active: true })).status, 200);
    assert.ok((await env.api('GET', '/api/barbers')).body.barbers.find((b) => b.id === nii.bid));
  });

  it('services: create, edit, hide; bookings keep their price snapshot', async () => {
    const b = await book();
    const created = await as(adminC, 'POST', '/api/admin/services', { name: 'Shave', kind: 'fixed', minutes: 25, price_pesewas: 3500 });
    assert.equal(created.status, 201);
    assert.equal(created.body.service.price_label, 'GH₵35.00');
    const pub = await env.api('GET', `/api/services?barber_id=${kojo}`);
    assert.equal(pub.body.services.find((s) => s.name === 'Shave').duration_min, 25);

    assert.equal((await as(adminC, 'PUT', `/api/admin/services/${haircut}`, { price_pesewas: 5000 })).status, 200);
    const snap = await as(kojoC, 'GET', `/api/barber/bookings?date=${TUE}`);
    assert.equal(snap.body.bookings.find((x) => x.id === b.body.booking.id).price_pesewas, 4000);
    assert.equal((await env.api('GET', '/api/services')).body.services.find((s) => s.id === haircut).price_pesewas, 5000);
    await as(adminC, 'PUT', `/api/admin/services/${haircut}`, { price_pesewas: 4000 });

    assert.equal((await as(adminC, 'PUT', `/api/admin/services/${created.body.service.id}`, { active: false })).status, 200);
    assert.equal((await env.api('GET', '/api/services')).body.services.find((s) => s.name === 'Shave'), undefined);
    assert.equal((await as(adminC, 'GET', '/api/admin/services')).body.services.find((s) => s.name === 'Shave').active, false);
    for (const bad of [{ name: 'X' }, { kind: 'weird' }, { price_pesewas: -1 }, { minutes: 999 }, { kind: 'fixed', minutes: 0 }]) {
      assert.equal((await as(adminC, 'PUT', `/api/admin/services/${created.body.service.id}`, bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await as(adminC, 'POST', '/api/admin/services', { name: 'No price', kind: 'avg' })).status, 400);
    assert.equal((await as(adminC, 'PUT', '/api/admin/services/99999', { active: true })).status, 404);
  });

  it('settings: whitelisted keys only, validated, and visible on /api/shop', async () => {
    const r = await as(adminC, 'PUT', '/api/admin/settings', { shop_name: 'Fresh Cuts Accra', booking_window_days: 14 });
    assert.equal(r.status, 200);
    assert.equal(r.body.settings.shop_name, 'Fresh Cuts Accra');
    assert.equal((await env.api('GET', '/api/shop')).body.name ?? (await env.api('GET', '/api/shop')).body.shop_name, 'Fresh Cuts Accra');
    // the shorter window is enforced for new bookings
    assert.equal((await book({ date: '2030-02-20' })).status, 400);
    for (const bad of [{ booking_window_days: 0 }, { booking_window_days: 'x' }, { currency: 'USD' }, { phone: 'abc' }, {}]) {
      assert.equal((await as(adminC, 'PUT', '/api/admin/settings', bad)).status, 400, JSON.stringify(bad));
    }
    await as(adminC, 'PUT', '/api/admin/settings', { shop_name: 'The Barber Shop', booking_window_days: 30 });
  });

  it('walk-in chair moves to one barber at a time and refuses a barber with upcoming bookings', async () => {
    const busy = await book(); // kojo has a requested booking
    const refused = await as(adminC, 'PUT', `/api/admin/barbers/${kojo}/walkin-chair`, { enabled: true });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error.code, 'has_open_bookings');
    await as(kojoC, 'POST', `/api/barber/bookings/${busy.body.booking.id}/decline`);
    assert.equal((await as(adminC, 'PUT', `/api/admin/barbers/${yaw}/walkin-chair`, { enabled: true })).status, 200);
    const flags = await env.pool.query('SELECT id FROM barbers WHERE is_walkin_chair');
    assert.deepEqual(flags.rows.map((r) => r.id), [yaw], 'exactly one chair, Sam lost the flag');
    const blocked = await book({ barber_id: yaw });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.code, 'walkin_chair_not_bookable');
    // put it back
    assert.equal((await as(adminC, 'PUT', `/api/admin/barbers/${sam}/walkin-chair`, { enabled: true })).status, 200);
    assert.equal((await as(adminC, 'PUT', `/api/admin/barbers/${yaw}/walkin-chair`, { enabled: 'yes' })).status, 400);
    assert.equal((await as(adminC, 'PUT', '/api/admin/barbers/99999/walkin-chair', { enabled: true })).status, 404);
  });
});

describe('live events (SSE)', () => {
  // Open a stream and collect text until stop() is called.
  async function listen(cookie) {
    const ac = new AbortController();
    const res = await fetch(`${env.baseUrl}/api/events`, { headers: { cookie }, signal: ac.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    let text = '';
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    const pump = (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          text += dec.decode(value);
        }
      } catch { /* aborted */ }
    })();
    const waitFor = async (needle, ms = 2000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (text.includes(needle)) return true;
        await new Promise((r) => setTimeout(r, 25));
      }
      return false;
    };
    return { get text() { return text; }, waitFor, stop: async () => { ac.abort(); await pump; } };
  }

  it('pushes booking_requested to the barber concerned and the clerk, never to another barber', async () => {
    const [k, y, c] = [await listen(kojoC), await listen(yawC), await listen(clerkC)];
    try {
      await book(); // for kojo
      assert.ok(await k.waitFor('event: booking_requested'), 'kojo is told');
      assert.ok(await c.waitFor('event: booking_requested'), 'clerk is told');
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(y.text.includes('booking_requested'), false, 'yaw hears nothing about kojo');
      assert.match(k.text, /"booking_id"/);
      assert.equal(k.text.includes('Ama'), false, 'events carry ids, not customer details');
    } finally {
      await Promise.all([k.stop(), y.stop(), c.stop()]);
    }
  });

  it('clerk actions announce queue_changed to the barber affected', async () => {
    const k = await listen(kojoC);
    try {
      const b = await book({ date: TODAY, start_min: 540 });
      await as(kojoC, 'POST', `/api/barber/bookings/${b.body.booking.id}/confirm`);
      await as(clerkC, 'POST', `/api/clerk/barbers/${kojo}/next`);
      assert.ok(await k.waitFor('event: queue_changed'));
      assert.ok(await k.waitFor('"status":"in_chair"'));
    } finally {
      await k.stop();
    }
  });
});
