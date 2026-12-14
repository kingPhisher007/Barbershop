import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { recordAudit } from '../src/services/audit.js';
import { startTestEnv } from './helpers.js';

let env;
let kojo, yaw;
let haircut;
let kojoC, yawC, clerkC, adminC;
const TUE = '2030-01-08'; // clock: Monday 2030-01-07 08:00
const CSRF = { 'x-requested-with': 'barber-app' };

const as = (cookie, method, url, body) => env.api(method, url, { cookie, headers: CSRF, body });
const book = (over = {}) =>
  env.api('POST', '/api/bookings', {
    body: { barber_id: kojo, service_id: haircut, date: TUE, start_min: 540, name: 'Ama Owusu', phone: '0241234567', ...over },
  });
const alertsFor = async (template) => (await env.pool.query('SELECT * FROM alerts_log WHERE template=$1 ORDER BY id', [template])).rows;
const auditRows = async () => (await env.pool.query('SELECT * FROM audit_log ORDER BY id')).rows;

before(async () => {
  env = await startTestEnv();
  [kojo, yaw] = await Promise.all(['kojo', 'yaw'].map((l) => env.barberId(l)));
  haircut = (await env.api('GET', '/api/services')).body.services.find((s) => s.name === 'Haircut').id;
  [kojoC, yawC, clerkC, adminC] = await Promise.all(['kojo', 'yaw', 'clerk', 'admin'].map((l) => env.staffCookie(l)));
});
after(() => env.stop());
beforeEach(async () => {
  await env.reset();
  await env.pool.query('TRUNCATE audit_log RESTART IDENTITY');
  await env.pool.query("DELETE FROM settings WHERE key='booking_mode'");
  await env.pool.query('UPDATE barbers SET can_edit_profile=TRUE, can_edit_portfolio=TRUE, can_edit_hours=FALSE').catch(() => {});
  env.setNow('2030-01-07T08:00:00Z');
});

describe('history', () => {
  it('is clerk/admin only, newest first, limit validated', async () => {
    await recordAudit(env.pool, { id: null, name: 'Test' }, { action: 'one', summary: 'First' });
    await recordAudit(env.pool, { id: null, name: 'Test' }, { action: 'two', summary: 'Second', barberId: kojo });
    const r = await as(clerkC, 'GET', '/api/clerk/history');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.history.map((h) => h.summary), ['Second', 'First']);
    assert.equal(r.body.history[0].barber_id, kojo);
    assert.match(r.body.history[0].at, /^\d{4}-\d\d-\d\dT/);
    assert.equal((await as(adminC, 'GET', '/api/clerk/history')).status, 200);
    assert.equal((await as(kojoC, 'GET', '/api/clerk/history')).status, 403);
    assert.equal((await env.api('GET', '/api/clerk/history')).status, 401);
    assert.equal((await as(clerkC, 'GET', '/api/clerk/history?limit=0')).status, 400);
    assert.equal((await as(clerkC, 'GET', '/api/clerk/history?limit=501')).status, 400);
    assert.equal((await as(clerkC, 'GET', '/api/clerk/history?limit=1')).body.history.length, 1);
  });
});

describe('public booking and booking_mode', () => {
  it('clerk mode (default): status requested, barber not alerted, nothing sent to him', async () => {
    const r = await book();
    assert.equal(r.status, 201);
    assert.equal(r.body.booking.status, 'requested');
    assert.equal((await alertsFor('booking_forwarded')).length, 0);
    assert.equal((await alertsFor('booking_confirmed')).length, 0);
    const a = await auditRows();
    assert.equal(a.length, 1);
    assert.equal(a[0].action, 'booking_created');
    assert.equal(a[0].actor_staff_id, null);
    assert.match(a[0].summary, /Ama Owusu/);
  });

  it('auto mode confirms at once and alerts the customer and the barber', async () => {
    assert.equal((await as(adminC, 'PUT', '/api/admin/settings', { booking_mode: 'auto' })).status, 200);
    const r = await book();
    assert.equal(r.body.booking.status, 'confirmed');
    const toCustomer = await alertsFor('booking_confirmed');
    const toBarber = await alertsFor('booking_forwarded');
    assert.equal(toCustomer.length, 1);
    assert.equal(toCustomer[0].to_phone, '+233241234567');
    assert.equal(toBarber.length, 1);
    assert.equal(toBarber[0].to_phone, '+233200000001');
  });

  it('auto mode does not touch bookings that were already requested', async () => {
    const early = await book();
    await as(adminC, 'PUT', '/api/admin/settings', { booking_mode: 'auto' });
    await book({ start_min: 610 });
    const q = await env.pool.query('SELECT id, status FROM bookings ORDER BY id');
    assert.deepEqual(q.rows.map((x) => x.status), ['requested', 'confirmed']);
    assert.equal(q.rows[0].id, early.body.booking.id);
  });

  it('customer cancel: a requested booking alerts nobody, a confirmed one alerts the barber', async () => {
    const a = await book();
    await env.api('POST', `/api/bookings/${a.body.manage_token}/cancel`);
    assert.equal((await alertsFor('booking_cancelled')).length, 0);
    const b = await book({ start_min: 610 });
    await env.pool.query("UPDATE bookings SET status='confirmed' WHERE id=$1", [b.body.booking.id]);
    await env.api('POST', `/api/bookings/${b.body.manage_token}/cancel`);
    const log = await alertsFor('booking_cancelled');
    assert.equal(log.length, 1);
    assert.equal(log[0].to_phone, '+233200000001');
    assert.ok((await auditRows()).some((x) => x.action === 'booking_cancelled_by_customer'));
  });
});

describe('clerk: bookings', () => {
  const idOf = (r) => r.body.booking.id;

  it('incoming lists waiting requests from today on, not settled ones', async () => {
    const a = await book();
    const b = await book({ start_min: 610 });
    await as(clerkC, 'POST', `/api/clerk/bookings/${idOf(b)}/confirm`);
    const r = await as(clerkC, 'GET', '/api/clerk/incoming');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.incoming.map((x) => x.id), [idOf(a)]);
    assert.equal(r.body.incoming[0].customer.phone, '+233241234567');
    assert.equal((await as(kojoC, 'GET', '/api/clerk/incoming')).status, 403);
    assert.equal((await env.api('GET', '/api/clerk/incoming')).status, 401);
  });

  it('confirm forwards: customer and barber are alerted once; a second decision is 409 and sends nothing more', async () => {
    const id = idOf(await book());
    const c = await as(clerkC, 'POST', `/api/clerk/bookings/${id}/confirm`);
    assert.equal(c.status, 200);
    assert.equal(c.body.booking.status, 'confirmed');
    assert.equal((await alertsFor('booking_confirmed')).length, 1);
    const fw = await alertsFor('booking_forwarded');
    assert.equal(fw.length, 1);
    assert.equal(fw[0].to_phone, '+233200000001');
    const again = await as(clerkC, 'POST', `/api/clerk/bookings/${id}/confirm`);
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'invalid_state');
    assert.equal((await as(clerkC, 'POST', `/api/clerk/bookings/${id}/decline`)).status, 409);
    assert.equal((await alertsFor('booking_confirmed')).length, 1);
    assert.equal((await alertsFor('booking_forwarded')).length, 1);
  });

  it('two taps at once: exactly one wins', async () => {
    const id = idOf(await book());
    const rs = await Promise.all([
      as(clerkC, 'POST', `/api/clerk/bookings/${id}/confirm`),
      as(adminC, 'POST', `/api/clerk/bookings/${id}/decline`),
    ]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
  });

  it('a barber cannot confirm; unknown ids are 404, bad ids 400', async () => {
    const id = idOf(await book());
    assert.equal((await as(kojoC, 'POST', `/api/clerk/bookings/${id}/confirm`)).status, 403);
    assert.equal((await as(clerkC, 'POST', '/api/clerk/bookings/99999/confirm')).status, 404);
    assert.equal((await as(clerkC, 'POST', '/api/clerk/bookings/abc/confirm')).status, 400);
  });

  it('decline stores the reason, frees the slot, alerts the customer with the reason, not the barber', async () => {
    const id = idOf(await book());
    const d = await as(clerkC, 'POST', `/api/clerk/bookings/${id}/decline`, { reason: 'Kojo is out that afternoon' });
    assert.equal(d.status, 200);
    assert.equal(d.body.booking.status, 'declined');
    const log = await alertsFor('booking_declined');
    assert.equal(log.length, 1);
    assert.match(log[0].payload.text, /Reason: Kojo is out that afternoon/);
    assert.equal((await alertsFor('booking_forwarded')).length + (await alertsFor('booking_removed')).length, 0);
    assert.equal((await book()).status, 201, 'same slot can be booked again');
    assert.equal((await as(clerkC, 'POST', `/api/clerk/bookings/${id}/decline`, { reason: 'x'.repeat(121) })).status, 400);
  });

  it('cancel: a requested booking only tells the customer; a confirmed one also tells the barber', async () => {
    const a = idOf(await book());
    assert.equal((await as(clerkC, 'POST', `/api/clerk/bookings/${a}/cancel`, { reason: 'Shop closed' })).body.booking.status, 'cancelled');
    assert.equal((await alertsFor('booking_cancelled_by_shop')).length, 1);
    assert.equal((await alertsFor('booking_removed')).length, 0);
    const b = idOf(await book());
    await as(clerkC, 'POST', `/api/clerk/bookings/${b}/confirm`);
    await as(clerkC, 'POST', `/api/clerk/bookings/${b}/cancel`);
    assert.equal((await alertsFor('booking_cancelled_by_shop')).length, 2);
    assert.equal((await alertsFor('booking_removed')).length, 1);
    assert.equal((await as(clerkC, 'POST', `/api/clerk/bookings/${b}/cancel`)).status, 409);
  });

  it('reschedule to another barber and time: row changes, confirmed booking alerts customer, new barber and old barber', async () => {
    const id = idOf(await book());
    await as(clerkC, 'POST', `/api/clerk/bookings/${id}/confirm`);
    await env.pool.query("DELETE FROM alerts_log");
    const yawStart = (await env.api('GET', `/api/barbers/${yaw}/slots?date=${TUE}&service_id=${haircut}`)).body.slots.find((s) => s.available).start_min;
    const r = await as(clerkC, 'POST', `/api/clerk/bookings/${id}/reschedule`, { barber_id: yaw, start_min: yawStart });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.booking.barber.id, yaw);
    assert.equal(r.body.booking.start_min, yawStart);
    assert.equal(r.body.booking.status, 'confirmed');
    assert.equal((await alertsFor('booking_rescheduled')).length, 1);
    assert.equal((await alertsFor('booking_forwarded')).length, 1);
    assert.equal((await alertsFor('booking_removed')).length, 1);
    const hist = (await auditRows()).find((x) => x.action === 'booking_rescheduled');
    assert.match(hist.summary, /moved/);
  });

  it('reschedule: moving inside its own old slot works, onto another booking is 409 and changes nothing, inactive barber is 404', async () => {
    const a = idOf(await book());
    const b = idOf(await book({ start_min: 645 }));
    const own = await as(clerkC, 'POST', `/api/clerk/bookings/${a}/reschedule`, { start_min: 575 });
    assert.equal(own.status, 200, JSON.stringify(own.body)); // 575 overlaps its own old 540-580
    const clash = await as(clerkC, 'POST', `/api/clerk/bookings/${a}/reschedule`, { start_min: 610 });
    assert.equal(clash.status, 409);
    assert.equal(clash.body.error.code, 'slot_unavailable');
    assert.equal((await env.pool.query('SELECT start_min FROM bookings WHERE id=$1', [a])).rows[0].start_min, 575);
    await env.pool.query("UPDATE barbers SET active=FALSE WHERE id=$1", [yaw]);
    assert.equal((await as(clerkC, 'POST', `/api/clerk/bookings/${b}/reschedule`, { barber_id: yaw, start_min: 540 })).status, 404);
    await env.pool.query("UPDATE barbers SET active=TRUE WHERE id=$1", [yaw]);
    assert.equal((await as(clerkC, 'POST', `/api/clerk/bookings/${b}/reschedule`, { start_min: 'noon' })).status, 400);
  });

  it('reschedule of a requested booking sends no alerts; a declined one cannot move', async () => {
    const a = idOf(await book());
    assert.equal((await as(clerkC, 'POST', `/api/clerk/bookings/${a}/reschedule`, { start_min: 575 })).status, 200);
    assert.equal((await alertsFor('booking_rescheduled')).length, 0);
    await as(clerkC, 'POST', `/api/clerk/bookings/${a}/decline`);
    assert.equal((await as(clerkC, 'POST', `/api/clerk/bookings/${a}/reschedule`, { start_min: 540 })).status, 409);
  });

  it('clerk books a phone-in: confirmed at once, both alerted, taken slot is 409, past date is 400', async () => {
    const body = { barber_id: kojo, service_id: haircut, date: TUE, start_min: 540, name: 'Kwesi Phone', phone: '0249999999' };
    const r = await as(clerkC, 'POST', '/api/clerk/bookings', body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.booking.status, 'confirmed');
    assert.equal((await alertsFor('booking_confirmed')).length, 1);
    assert.equal((await alertsFor('booking_forwarded')).length, 1);
    assert.equal((await as(clerkC, 'POST', '/api/clerk/bookings', body)).status, 409);
    assert.equal((await as(clerkC, 'POST', '/api/clerk/bookings', { ...body, date: '2030-01-01' })).status, 400);
    assert.equal((await as(kojoC, 'POST', '/api/clerk/bookings', body)).status, 403);
  });

  it('day list shows every status for every barber, ordered', async () => {
    const a = idOf(await book());
    const b = idOf(await book({ start_min: 610 }));
    await as(clerkC, 'POST', `/api/clerk/bookings/${b}/decline`);
    const r = await as(clerkC, 'GET', `/api/clerk/bookings?date=${TUE}`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.bookings.map((x) => [x.id, x.status]), [[a, 'requested'], [b, 'declined']]);
    assert.equal(r.body.date, TUE);
    assert.equal((await as(clerkC, 'GET', '/api/clerk/bookings?date=nope')).status, 400);
  });

  it('every action writes a history line', async () => {
    const a = idOf(await book());
    await as(clerkC, 'POST', `/api/clerk/bookings/${a}/confirm`);
    await as(clerkC, 'POST', `/api/clerk/bookings/${a}/reschedule`, { start_min: 575 });
    await as(clerkC, 'POST', `/api/clerk/bookings/${a}/cancel`);
    const actions = (await auditRows()).map((x) => x.action);
    assert.deepEqual(actions, ['booking_created', 'booking_confirmed', 'booking_rescheduled', 'booking_cancelled']);
    assert.ok((await auditRows()).slice(1).every((x) => x.actor_name === 'Front Desk' && x.actor_staff_id), 'actor is the staff member');
  });
});

describe('clerk: barber schedules', () => {
  const slotsOf = async (barber, date = TUE) =>
    (await env.api('GET', `/api/barbers/${barber}/slots?date=${date}&service_id=${haircut}`)).body.slots;
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
  const uploadPhoto = (cookie) => {
    const fd = new FormData();
    fd.append('image', new Blob([PNG], { type: 'image/png' }), 'cut.png');
    return fetch(`${env.baseUrl}/api/barber/portfolio`, { method: 'POST', headers: { cookie, ...CSRF }, body: fd }).then((r) => r.status);
  };

  it('GET /barbers lists each active barber with hours, time off, settings and permissions', async () => {
    const r = await as(clerkC, 'GET', '/api/clerk/barbers');
    assert.equal(r.status, 200);
    const k = r.body.barbers.find((b) => b.id === kojo);
    assert.equal(k.avg_cut_min, 35);
    assert.equal(k.hours.length, 6);
    assert.deepEqual(k.permissions, { profile: true, portfolio: true, hours: false });
    assert.equal((await as(kojoC, 'GET', '/api/clerk/barbers')).status, 403);
  });

  it('clerk sets hours: the public slots change; bad hours are 400 and change nothing', async () => {
    const before = (await slotsOf(yaw)).length;
    const r = await as(clerkC, 'PUT', `/api/clerk/barbers/${yaw}/hours`, { hours: [{ weekday: 2, start_min: 540, end_min: 660 }] });
    assert.equal(r.status, 200);
    const after = (await slotsOf(yaw)).length;
    assert.ok(after < before && after > 0, `${before} -> ${after}`);
    assert.equal((await as(clerkC, 'PUT', `/api/clerk/barbers/${yaw}/hours`, { hours: [{ weekday: 2, start_min: 700, end_min: 600 }] })).status, 400);
    assert.equal((await slotsOf(yaw)).length, after);
    assert.equal((await as(clerkC, 'PUT', '/api/clerk/barbers/99999/hours', { hours: [] })).status, 404);
    assert.ok((await auditRows()).some((x) => x.action === 'barber_hours_changed' && x.barber_id === yaw));
  });

  it('clerk changes cut time and buffer; slots follow; ranges validated', async () => {
    const before = (await slotsOf(kojo)).length;
    assert.equal((await as(clerkC, 'PUT', `/api/clerk/barbers/${kojo}/settings`, { avg_cut_min: 60, buffer_min: 0 })).status, 200);
    assert.ok((await slotsOf(kojo)).length < before);
    assert.equal((await as(clerkC, 'PUT', `/api/clerk/barbers/${kojo}/settings`, { avg_cut_min: 5 })).status, 400);
    assert.equal((await as(clerkC, 'PUT', `/api/clerk/barbers/${kojo}/settings`, {})).status, 400);
    assert.ok((await auditRows()).some((x) => x.action === 'barber_settings_changed'));
    await as(clerkC, 'PUT', `/api/clerk/barbers/${kojo}/settings`, { avg_cut_min: 35, buffer_min: 5 });
  });

  it('clerk adds and removes time off; the warning counts bookings that day; the day closes', async () => {
    await book();
    const r = await as(clerkC, 'POST', `/api/clerk/barbers/${kojo}/time-off`, { date: TUE, reason: 'Family event' });
    assert.equal(r.status, 201);
    assert.equal(Number(r.body.open_bookings_that_day), 1);
    assert.equal((await slotsOf(kojo)).length, 0);
    assert.equal((await as(clerkC, 'POST', `/api/clerk/barbers/${kojo}/time-off`, { date: '2030-01-01' })).status, 400);
    assert.equal((await as(clerkC, 'DELETE', `/api/clerk/barbers/${yaw}/time-off/${r.body.time_off.id}`)).status, 404, "not that barber's");
    assert.equal((await as(clerkC, 'DELETE', `/api/clerk/barbers/${kojo}/time-off/${r.body.time_off.id}`)).status, 200);
    assert.ok((await slotsOf(kojo)).length > 0);
    const acts = (await auditRows()).map((x) => x.action);
    assert.ok(acts.includes('barber_time_off_added') && acts.includes('barber_time_off_removed'));
  });

  it('barber with default permissions: profile and photos yes, hours/time off/cut time no', async () => {
    const pr = await as(kojoC, 'GET', '/api/barber/profile');
    assert.deepEqual(pr.body.permissions, { profile: true, portfolio: true, hours: false });
    assert.equal((await as(kojoC, 'PUT', '/api/barber/profile', { bio: 'New bio' })).status, 200);
    assert.equal(await uploadPhoto(kojoC), 201);
    assert.equal((await as(kojoC, 'PUT', '/api/barber/hours', { hours: [] })).status, 403);
    assert.equal((await as(kojoC, 'POST', '/api/barber/time-off', { date: TUE })).status, 403);
    assert.equal((await as(kojoC, 'PUT', '/api/barber/profile', { avg_cut_min: 20 })).status, 403);
    assert.equal((await as(kojoC, 'GET', '/api/barber/time-off')).status, 200, 'he can still look');
    const acts = (await auditRows()).map((x) => x.action);
    assert.ok(acts.includes('barber_profile_updated') && acts.includes('barber_photo_added'));
  });

  it('a mixed body with one forbidden field is refused whole: nothing saved', async () => {
    await as(kojoC, 'PUT', '/api/barber/profile', { bio: 'Original bio' });
    const r = await as(kojoC, 'PUT', '/api/barber/profile', { bio: 'Sneaky', avg_cut_min: 15 });
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, 'not_allowed');
    const row = (await env.pool.query('SELECT bio, avg_cut_min FROM barbers WHERE id=$1', [kojo])).rows[0];
    assert.deepEqual(row, { bio: 'Original bio', avg_cut_min: 35 });
  });

  it('flags are read per request: switching them takes effect at once', async () => {
    await env.pool.query('UPDATE barbers SET can_edit_hours=TRUE, can_edit_profile=FALSE, can_edit_portfolio=FALSE WHERE id=$1', [kojo]);
    assert.equal((await as(kojoC, 'PUT', '/api/barber/hours', { hours: [{ weekday: 2, start_min: 540, end_min: 720 }] })).status, 200);
    assert.equal((await as(kojoC, 'PUT', '/api/barber/profile', { bio: 'x' })).status, 403);
    assert.equal(await uploadPhoto(kojoC), 403);
    assert.equal((await as(kojoC, 'DELETE', '/api/barber/portfolio/1')).status, 403);
    assert.equal((await as(yawC, 'PUT', '/api/barber/hours', { hours: [] })).status, 403, 'another barber is unaffected');
    await env.pool.query('UPDATE barbers SET can_edit_hours=FALSE, can_edit_profile=TRUE, can_edit_portfolio=TRUE WHERE id=$1', [kojo]);
    await as(clerkC, 'PUT', `/api/clerk/barbers/${kojo}/hours`, { hours: [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_min: 540, end_min: 1080 })) });
  });
});

describe('history of queue actions', () => {
  it('walk-in, booking status, next and walk-in status each write one history line', async () => {
    const b = await book({ date: '2030-01-07', start_min: 540 });
    await as(clerkC, 'POST', `/api/clerk/bookings/${b.body.booking.id}/confirm`);
    await env.pool.query('TRUNCATE audit_log RESTART IDENTITY');
    const w = await as(clerkC, 'POST', '/api/clerk/walkins', { name: 'Walk Kofi', barber_id: kojo });
    assert.equal(w.status, 201);
    assert.equal((await as(clerkC, 'POST', `/api/clerk/bookings/${b.body.booking.id}/status`, { status: 'in_chair' })).status, 200);
    assert.equal((await as(clerkC, 'POST', `/api/clerk/barbers/${kojo}/next`)).status, 200);
    assert.equal((await as(clerkC, 'POST', `/api/clerk/walkins/${w.body.walkin.id}/status`, { status: 'left' })).status, 200);
    const rows = await auditRows();
    assert.deepEqual(rows.map((x) => x.action), ['walkin_added', 'booking_status', 'queue_next', 'walkin_status']);
    assert.match(rows[0].summary, /Walk Kofi/);
    assert.match(rows[2].summary, /Next for Kojo/);
    assert.ok(rows.every((x) => x.actor_name === 'Front Desk' && x.barber_id === kojo));
  });

  it('a refused action writes nothing', async () => {
    await env.pool.query('TRUNCATE audit_log RESTART IDENTITY');
    assert.equal((await as(clerkC, 'POST', '/api/clerk/walkins/99999/status', { status: 'left' })).status, 404);
    assert.equal((await auditRows()).length, 0);
  });
});

describe('admin controls', () => {
  const perms = (barber, body, cookie = adminC) => as(cookie, 'PUT', `/api/admin/barbers/${barber}/permissions`, body);

  it('admin hands out and takes back what a barber may edit; it applies to that barber only', async () => {
    const r = await perms(kojo, { can_edit_hours: true });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.barber.permissions, { profile: true, portfolio: true, hours: true });
    const week = [{ weekday: 2, start_min: 540, end_min: 720 }];
    assert.equal((await as(kojoC, 'PUT', '/api/barber/hours', { hours: week })).status, 200);
    assert.equal((await as(yawC, 'PUT', '/api/barber/hours', { hours: week })).status, 403);
    await perms(kojo, { can_edit_hours: false, can_edit_profile: false });
    assert.equal((await as(kojoC, 'PUT', '/api/barber/hours', { hours: week })).status, 403);
    assert.equal((await as(kojoC, 'PUT', '/api/barber/profile', { bio: 'x' })).status, 403);
    const acts = (await auditRows()).filter((x) => x.action === 'barber_permissions_changed');
    assert.equal(acts.length, 2);
    assert.match(acts[0].summary, /Kojo/);
    await as(clerkC, 'PUT', `/api/clerk/barbers/${kojo}/hours`, { hours: [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_min: 540, end_min: 1080 })) });
  });

  it('only admin may; bad input is refused; unknown barber is 404', async () => {
    assert.equal((await perms(kojo, { can_edit_hours: true }, clerkC)).status, 403);
    assert.equal((await perms(kojo, { can_edit_hours: true }, kojoC)).status, 403);
    assert.equal((await perms(kojo, {})).status, 400);
    assert.equal((await perms(kojo, { can_edit_hours: 'yes' })).status, 400);
    assert.equal((await perms(kojo, { can_fly: true })).status, 400);
    assert.equal((await perms(99999, { can_edit_hours: true })).status, 404);
    assert.equal((await auditRows()).length, 0, 'refused changes leave no history');
  });

  it('staff list shows each barber\'s permissions', async () => {
    const r = await as(adminC, 'GET', '/api/admin/staff');
    const k = r.body.staff.find((s) => s.barber?.id === kojo);
    assert.deepEqual(k.barber.permissions, { profile: true, portfolio: true, hours: false });
  });

  it('switching an account off ends the session at once and is in the history; so is a booking_mode change', async () => {
    const staffId = (await env.pool.query("SELECT id FROM staff WHERE login='yaw'")).rows[0].id;
    assert.equal((await as(yawC, 'GET', '/api/barber/bookings')).status, 200);
    assert.equal((await as(adminC, 'PUT', `/api/admin/staff/${staffId}`, { active: false })).status, 200);
    assert.equal((await as(yawC, 'GET', '/api/barber/bookings')).status, 401);
    await as(adminC, 'PUT', `/api/admin/staff/${staffId}`, { active: true });
    assert.equal((await as(adminC, 'PUT', '/api/admin/settings', { booking_mode: 'bogus' })).status, 400);
    assert.equal((await as(adminC, 'PUT', '/api/admin/settings', { booking_mode: 'auto' })).status, 200);
    const acts = (await auditRows()).map((x) => x.action);
    assert.deepEqual(acts, ['account_switched_off', 'account_switched_on', 'settings_changed']);
    const last = (await auditRows()).at(-1);
    assert.match(last.summary, /booking mode/i);
    assert.match(last.summary, /auto/);
  });
});
