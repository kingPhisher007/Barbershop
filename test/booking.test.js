import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { startTestEnv } from './helpers.js';

let env;
let kojo, yaw, sam;
let haircut, haircutBeard;
const TUE = '2030-01-08'; // clock is Monday 2030-01-07 08:00
const SUN = '2030-01-13';

const body = (over = {}) => ({ barber_id: kojo, service_id: haircut, date: TUE, start_min: 540, name: 'Ama Owusu', phone: '0241234567', ...over });
const book = (over, headers) => env.api('POST', '/api/bookings', { body: body(over), headers });

before(async () => {
  env = await startTestEnv();
  [kojo, yaw, sam] = await Promise.all(['kojo', 'yaw', 'sam'].map((l) => env.barberId(l)));
  const svc = await env.api('GET', '/api/services');
  haircut = svc.body.services.find((s) => s.name === 'Haircut').id;
  haircutBeard = svc.body.services.find((s) => s.name === 'Haircut + beard').id;
});
after(() => env.stop());
beforeEach(() => env.reset());

describe('public catalog', () => {
  it('health, shop', async () => {
    const h = await env.api('GET', '/api/health');
    assert.equal(h.status, 200);
    assert.equal(h.body.status, 'ok');
    const s = await env.api('GET', '/api/shop');
    assert.equal(s.status, 200);
    assert.equal(s.body.currency, 'GHS');
  });

  it('lists barbers with next_free_today, initials, walk-in flag', async () => {
    const r = await env.api('GET', '/api/barbers');
    assert.equal(r.status, 200);
    assert.equal(r.body.barbers.length, 4);
    const k = r.body.barbers.find((b) => b.display_name === 'Kojo Mensah');
    assert.equal(k.initials, 'KM');
    assert.equal(k.avg_cut_min, 35);
    assert.equal(k.next_free_today, '9:00 AM'); // clock is Mon 08:00
    assert.equal(k.portfolio_count, 0);
    const s = r.body.barbers.find((b) => b.display_name === 'Sam');
    assert.equal(s.is_walkin_chair, true);
    assert.equal(s.next_free_today, null);
  });

  it('next_free_today moves with the clock and booked slots', async () => {
    env.setNow('2030-01-07T09:00:00Z'); // cutoff 9:10 -> 9:40
    try {
      const r = await env.api('GET', '/api/barbers');
      assert.equal(r.body.barbers.find((b) => b.id === kojo).next_free_today, '9:40 AM');
      await book({ date: '2030-01-07', start_min: 580 });
      const r2 = await env.api('GET', '/api/barbers');
      assert.equal(r2.body.barbers.find((b) => b.id === kojo).next_free_today, '10:20 AM'); // straight after the 9:40
    } finally {
      env.setNow('2030-01-07T08:00:00Z');
    }
  });

  it('barber profile with weekly hours', async () => {
    const r = await env.api('GET', `/api/barbers/${kojo}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.barber.specialty, 'Fades & tapers');
    assert.equal(r.body.hours.length, 6);
    assert.deepEqual(r.body.hours[0], { weekday: 1, start_min: 540, end_min: 1080, start_label: '9:00 AM', end_label: '6:00 PM' });
    assert.deepEqual(r.body.portfolio, []);
    assert.equal((await env.api('GET', '/api/barbers/99999')).status, 404);
    assert.equal((await env.api('GET', '/api/barbers/abc')).status, 400);
  });

  it('services with computed duration per barber', async () => {
    const r = await env.api('GET', `/api/services?barber_id=${kojo}`);
    const by = Object.fromEntries(r.body.services.map((s) => [s.name, s]));
    assert.equal(by.Haircut.duration_min, 35);
    assert.equal(by['Haircut + beard'].duration_min, 50);
    assert.equal(by['Beard trim'].duration_min, 20);
    assert.equal(by['Kids cut'].duration_min, 30);
    assert.equal(by.Haircut.price_pesewas, 4000);
    assert.equal(by.Haircut.price_label, 'GH₵40.00');
    const r2 = await env.api('GET', `/api/services?barber_id=${yaw}`);
    assert.equal(r2.body.services.find((s) => s.name === 'Haircut').duration_min, 30);
    const none = await env.api('GET', '/api/services');
    assert.equal(none.body.services.find((s) => s.name === 'Haircut').duration_min, null);
  });
});

describe('slots', () => {
  const slotsUrl = (b, date, svc) => `/api/barbers/${b}/slots?date=${date}&service_id=${svc}`;

  it('returns the grid and strikes through taken times', async () => {
    const before = await env.api('GET', slotsUrl(kojo, TUE, haircut));
    assert.equal(before.status, 200);
    assert.equal(before.body.step_min, 40);
    assert.equal(before.body.duration_min, 35);
    assert.equal(before.body.slots.length, 13);
    assert.ok(before.body.slots.every((s) => s.available));

    assert.equal((await book()).status, 201); // 9:00
    const after = await env.api('GET', slotsUrl(kojo, TUE, haircut));
    assert.equal(after.body.slots.length, 13, 'taken slots stay listed');
    const by = Object.fromEntries(after.body.slots.map((s) => [s.start_min, s]));
    assert.equal(by[540].available, false);
    assert.equal(by[540].label, '9:00 AM');
    assert.equal(by[580].available, true); // the very next slot stays bookable
    assert.equal(by[620].available, true);
  });

  it('cancelled bookings free the slot again', async () => {
    const b = await book();
    await env.api('POST', `/api/bookings/${b.body.manage_token}/cancel`);
    const r = await env.api('GET', slotsUrl(kojo, TUE, haircut));
    assert.equal(r.body.slots[0].available, true);
  });

  it('closed Sunday has no slots; time off empties a day', async () => {
    assert.deepEqual((await env.api('GET', slotsUrl(kojo, SUN, haircut))).body.slots, []);
    await env.pool.query("INSERT INTO time_off (barber_id, date, reason) VALUES ($1,'2030-01-09','x')", [kojo]);
    assert.deepEqual((await env.api('GET', slotsUrl(kojo, '2030-01-09', haircut))).body.slots, []);
    await env.pool.query('DELETE FROM time_off');
  });

  it('today applies the 10 minute cutoff', async () => {
    env.setNow('2030-01-07T10:10:00Z');
    try {
      const r = await env.api('GET', slotsUrl(kojo, '2030-01-07', haircut));
      const by = Object.fromEntries(r.body.slots.map((s) => [s.start_min, s.available]));
      assert.equal(by[580], false); // 9:40
      assert.equal(by[620], true); // 10:20 is exactly now + 10
    } finally {
      env.setNow('2030-01-07T08:00:00Z');
    }
  });

  it('an in-chair walk-in blocks its time today', async () => {
    await env.pool.query(
      "INSERT INTO walkins (name, barber_id, date, status, called_at) VALUES ('Walk', $1, '2030-01-07', 'in_chair', '2030-01-07T08:20:00Z')",
      [kojo],
    );
    const r = await env.api('GET', slotsUrl(kojo, '2030-01-07', haircut));
    const by = Object.fromEntries(r.body.slots.map((s) => [s.start_min, s.available]));
    assert.equal(by[540], true); // 9:00 is after 8:20+35+5
    await env.pool.query("UPDATE walkins SET called_at='2030-01-07T09:05:00Z'");
    const r2 = await env.api('GET', slotsUrl(kojo, '2030-01-07', haircut));
    const by2 = Object.fromEntries(r2.body.slots.map((s) => [s.start_min, s.available]));
    assert.equal(by2[540], false); // 9:00-9:40 overlaps walk-in at 9:05
    assert.equal(by2[580], false);
    assert.equal(by2[620], true);
  });

  it('validation', async () => {
    assert.equal((await env.api('GET', `/api/barbers/${kojo}/slots?service_id=${haircut}`)).status, 400);
    assert.equal((await env.api('GET', `/api/barbers/${kojo}/slots?date=2030-02-30&service_id=${haircut}`)).status, 400);
    assert.equal((await env.api('GET', `/api/barbers/${kojo}/slots?date=${TUE}`)).status, 400);
    assert.equal((await env.api('GET', slotsUrl(kojo, '2030-01-06', haircut))).status, 400); // past
    assert.equal((await env.api('GET', slotsUrl(kojo, '2031-01-01', haircut))).status, 400); // too far
    assert.equal((await env.api('GET', slotsUrl(99999, TUE, haircut))).status, 404);
    assert.equal((await env.api('GET', slotsUrl(kojo, TUE, 99999))).status, 404);
  });

  it('the walk-in chair has no bookable slots', async () => {
    const r = await env.api('GET', slotsUrl(sam, TUE, haircut));
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'walkin_chair_not_bookable');
  });
});

describe('POST /api/bookings', () => {
  it('creates a booking: 201, tokens, normalised phone, alert + live event', async () => {
    const published = [];
    const orig = env.ctx.events.publish.bind(env.ctx.events);
    env.ctx.events.publish = (type, data, opts) => { published.push({ type, data, opts }); return orig(type, data, opts); };
    let r;
    try {
      r = await book({ phone: '024 123 4567' });
    } finally {
      env.ctx.events.publish = orig;
    }
    assert.equal(r.status, 201);
    assert.match(r.body.manage_token, /^[A-Za-z0-9_-]{16}$/);
    assert.match(r.body.customer_token, /^[0-9a-f]{64}$/);
    const b = r.body.booking;
    assert.equal(b.status, 'requested');
    assert.equal(b.date, TUE);
    assert.equal(b.start_min, 540);
    assert.equal(b.start_label, '9:00 AM');
    assert.equal(b.end_label, '9:35 AM');
    assert.equal(b.duration_min, 35);
    assert.equal(b.price_pesewas, 4000);
    assert.equal(b.barber.id, kojo);
    assert.equal(b.service.name, 'Haircut');
    assert.equal(b.customer.name, 'Ama Owusu');
    assert.equal(b.customer.phone, undefined, 'phone is not echoed');

    const c = await env.pool.query('SELECT name, phone FROM customers');
    assert.deepEqual(c.rows, [{ name: 'Ama Owusu', phone: '+233241234567' }]);

    // The clerk decides first: the barber is not alerted, and the live event reaches clerk/admin only.
    const log = await env.pool.query("SELECT * FROM alerts_log WHERE template IN ('booking_requested','booking_forwarded')");
    assert.equal(log.rowCount, 0);

    const ev = published.find((p) => p.type === 'booking_requested');
    assert.ok(ev);
    assert.equal(ev.opts.barberId, null);
    assert.equal(ev.data.booking_id, b.id);
    assert.equal(ev.data.barber_id, kojo);
  });

  it('snapshots price and duration; avg_plus uses barber avg + extra', async () => {
    const r = await book({ service_id: haircutBeard, start_min: 580 });
    assert.equal(r.status, 201);
    assert.equal(r.body.booking.duration_min, 50);
    assert.equal(r.body.booking.price_pesewas, 6000);
    await env.pool.query('UPDATE services SET price_pesewas=9999 WHERE id=$1', [haircutBeard]);
    try {
      const g = await env.api('GET', `/api/bookings/${r.body.manage_token}`);
      assert.equal(g.body.booking.price_pesewas, 6000);
    } finally {
      await env.pool.query('UPDATE services SET price_pesewas=6000 WHERE id=$1', [haircutBeard]);
    }
  });

  it('upserts the customer by phone and keeps the same token', async () => {
    const a = await book({ name: 'Ama' });
    const b = await env.api('POST', '/api/bookings', { headers: { 'x-customer-token': a.body.customer_token }, body: body({ name: 'Ama Owusu', phone: '+233241234567', start_min: 620 }) });
    assert.equal(a.body.customer_token, b.body.customer_token);
    assert.equal((await env.pool.query('SELECT count(*) FROM customers')).rows[0].count, 1);
    assert.equal((await env.pool.query('SELECT name FROM customers')).rows[0].name, 'Ama Owusu');
  });

  it('knowing a phone number is not enough to get that customer\'s token', async () => {
    const owner = await book();
    for (const headers of [{}, { 'x-customer-token': 'f'.repeat(64) }]) {
      const other = await env.api('POST', '/api/bookings', { headers, body: body({ start_min: headers['x-customer-token'] ? 620 : 580 }) });
      assert.equal(other.status, 201);
      assert.equal(other.body.customer_token, null);
      assert.notEqual(other.body.manage_token, owner.body.manage_token);
    }
  });

  it('one phone number can hold at most five upcoming online bookings', async () => {
    const made = [];
    for (const start_min of [540, 580, 620, 660, 700]) made.push(await book({ start_min }));
    assert.ok(made.every((r) => r.status === 201));
    const sixth = await book({ start_min: 740 });
    assert.equal(sixth.status, 409);
    assert.equal(sixth.body.error.code, 'too_many_bookings');
    assert.equal((await env.pool.query('SELECT count(*) FROM bookings')).rows[0].count, 5);
    assert.equal((await book({ start_min: 740, phone: '0551112222' })).status, 201);
    await env.api('POST', `/api/bookings/${made[0].body.manage_token}/cancel`);
    assert.equal((await book({ start_min: 780 })).status, 201, 'cancelling makes room');
  });

  it('a barber alert failure never fails the request', async () => {
    const orig = env.ctx.alerts.provider.send;
    env.ctx.alerts.provider.send = async () => { throw new Error('boom'); };
    try {
      assert.equal((await book()).status, 201);
    } finally {
      env.ctx.alerts.provider.send = orig;
    }
  });

  const bad = [
    ['missing name', { name: undefined }, 'name'],
    ['short name', { name: 'A' }, 'name'],
    ['long name', { name: 'x'.repeat(61) }, 'name'],
    ['non-string name', { name: 42 }, 'name'],
    ['missing phone', { phone: undefined }, 'phone'],
    ['bad phone', { phone: '12345' }, 'phone'],
    ['foreign phone', { phone: '+14155550123' }, 'phone'],
    ['bad date format', { date: '08-01-2030' }, 'date'],
    ['impossible date', { date: '2030-02-31' }, 'date'],
    ['past date', { date: '2030-01-06' }, 'date'],
    ['too far ahead', { date: '2031-06-01' }, 'date'],
    ['float start_min', { start_min: 540.5 }, 'start_min'],
    ['string start_min', { start_min: 'nine' }, 'start_min'],
    ['negative start_min', { start_min: -5 }, 'start_min'],
    ['huge start_min', { start_min: 5000 }, 'start_min'],
    ['missing barber_id', { barber_id: undefined }, 'barber_id'],
    ['bad barber_id', { barber_id: 'x' }, 'barber_id'],
    ['missing service_id', { service_id: undefined }, 'service_id'],
  ];
  for (const [label, over, field] of bad) {
    it(`400 ${label}`, async () => {
      const r = await book(over);
      assert.equal(r.status, 400);
      assert.equal(r.body.error.code, 'validation_error');
      assert.equal(r.body.error.field, field);
      assert.ok(r.body.error.message);
      assert.equal((await env.pool.query('SELECT count(*) FROM bookings')).rows[0].count, 0);
    });
  }

  it('404 for unknown barber/service', async () => {
    assert.equal((await book({ barber_id: 99999 })).status, 404);
    assert.equal((await book({ service_id: 99999 })).status, 404);
  });

  it('409 slot_unavailable for off-grid, closed-day and out-of-hours starts', async () => {
    for (const over of [{ start_min: 545 }, { date: SUN }, { start_min: 480 }, { start_min: 1060 }]) {
      const r = await book(over);
      assert.equal(r.status, 409, JSON.stringify(over));
      assert.equal(r.body.error.code, 'slot_unavailable');
    }
  });

  it('409 for today in the past / inside the cutoff', async () => {
    env.setNow('2030-01-07T09:00:00Z');
    try {
      const r = await book({ date: '2030-01-07', start_min: 540 });
      assert.equal(r.status, 409);
    } finally {
      env.setNow('2030-01-07T08:00:00Z');
    }
  });

  it('malformed JSON and non-object bodies are 400 with the error shape', async () => {
    const r = await env.api('POST', '/api/bookings', { raw: '{nope', headers: { 'content-type': 'application/json' } });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, 'invalid_json');
    const r2 = await env.api('POST', '/api/bookings', { body: [1, 2] });
    assert.equal(r2.status, 400);
    assert.equal(r2.body.error.code, 'validation_error');
  });

  it('the walk-in chair cannot be booked', async () => {
    const r = await book({ barber_id: sam });
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'walkin_chair_not_bookable');
    assert.equal((await env.pool.query('SELECT count(*) FROM bookings')).rows[0].count, 0);
  });

  it('an overlapping neighbour slot is refused, a later free one accepted', async () => {
    assert.equal((await book({ service_id: haircutBeard })).status, 201); // 9:00-9:50 (+5)
    const r = await book({ start_min: 580, phone: '0551112222' });
    assert.equal(r.status, 409);
    assert.equal((await book({ start_min: 620, phone: '0551112222' })).status, 201);
  });

  it('different barbers can take the same time', async () => {
    assert.equal((await book()).status, 201);
    assert.equal((await book({ barber_id: yaw, phone: '0551112222' })).status, 201);
  });

  it('exactly one of many concurrent requests for one slot wins', async () => {
    const N = 10;
    const results = await Promise.all(
      Array.from({ length: N }, (_, i) => book({ phone: `02412345${String(10 + i).padStart(2, '0')}`, name: `Person ${i}` })),
    );
    const codes = results.map((r) => r.status).sort();
    assert.equal(results.filter((r) => r.status === 201).length, 1, `statuses: ${codes}`);
    assert.equal(results.filter((r) => r.status === 409).length, N - 1, `statuses: ${codes}`);
    for (const r of results.filter((x) => x.status === 409)) assert.equal(r.body.error.code, 'slot_unavailable');
    assert.equal((await env.pool.query("SELECT count(*) FROM bookings WHERE status='requested'")).rows[0].count, 1);
  });

  it('concurrent requests for overlapping (not identical) slots also yield one winner', async () => {
    const starts = [540, 580, 540, 580, 540, 580]; // 50 min each, so the two starts overlap
    const results = await Promise.all(starts.map((s, i) => book({ service_id: haircutBeard, start_min: s, phone: `05511122${String(10 + i).padStart(2, '0')}` })));
    assert.equal(results.filter((r) => r.status === 201).length, 1);
  });

  it('rate limits booking creation', async () => {
    const { createApp } = await import('../src/app.js');
    const app = createApp(env.pool, { ...env.config, bookingRateMax: 2 }, { now: () => new Date('2030-01-07T08:00:00Z') });
    const server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
    try {
      const url = `http://127.0.0.1:${server.address().port}/api/bookings`;
      const post = async (start, phone) => {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body({ start_min: start, phone })) });
        return { status: r.status, body: await r.json() };
      };
      assert.equal((await post(540, '0241111111')).status, 201);
      assert.equal((await post(620, '0242222222')).status, 201);
      const r = await post(700, '0243333333');
      assert.equal(r.status, 429);
      assert.equal(r.body.error.code, 'rate_limited');
    } finally {
      app.locals.ctx.events.close();
      server.closeAllConnections?.();
      await new Promise((res) => server.close(res));
    }
  });
});

describe('GET /api/bookings/:token and cancel', () => {
  it('shows status with arrive_by and estimated_done; no queue info for future dates', async () => {
    const b = await book({ start_min: 620 }); // 10:20
    const r = await env.api('GET', `/api/bookings/${b.body.manage_token}`);
    assert.equal(r.status, 200);
    const x = r.body.booking;
    assert.equal(x.status, 'requested');
    assert.equal(x.arrive_by, '10:15 AM');
    assert.equal(x.arrive_by_min, 615);
    assert.equal(x.estimated_done, '10:55 AM');
    assert.equal(x.barber.display_name, 'Kojo Mensah');
    assert.equal(x.ahead, null);
    assert.equal(x.est_wait_min, null);
  });

  it('for today, reports people ahead and estimated wait from the queue', async () => {
    const today = '2030-01-07';
    const mk = async (phone, start) => (await book({ date: today, start_min: start, phone })).body;
    const first = await mk('0241000001', 540);
    const second = await mk('0241000002', 620);
    const third = await mk('0241000003', 700);
    // staff-side state set directly (stage B owns the routes): first is in the chair, second confirmed
    await env.pool.query("UPDATE bookings SET status='in_chair' WHERE manage_token=$1", [first.manage_token]);
    await env.pool.query("UPDATE bookings SET status='confirmed' WHERE manage_token=$1", [second.manage_token]);
    await env.pool.query(
      "INSERT INTO walkins (name, barber_id, date, status, created_at) VALUES ('Walker', $1, $2, 'waiting', '2030-01-07T08:30:00Z')",
      [kojo, today],
    ); // arrival 8:30 -> before 11:20
    const r = await env.api('GET', `/api/bookings/${third.manage_token}`);
    assert.equal(r.body.booking.ahead, 3); // in chair + confirmed 10:10 + walk-in
    assert.equal(r.body.booking.est_wait_min, 220); // 11:40 booking seen at 8:00: never less than the time left
    env.setNow('2030-01-07T11:00:00Z');
    try {
      assert.equal((await env.api('GET', `/api/bookings/${third.manage_token}`)).body.booking.est_wait_min, 105, 'a late queue counts people');
    } finally { env.setNow('2030-01-07T08:00:00Z'); }
    const f = await env.api('GET', `/api/bookings/${first.manage_token}`);
    assert.equal(f.body.booking.ahead, null); // in chair already
  });

  it('404 for unknown or malformed tokens', async () => {
    assert.equal((await env.api('GET', `/api/bookings/${'a'.repeat(64)}`)).status, 404);
    assert.equal((await env.api('GET', '/api/bookings/short')).status, 404);
    assert.equal((await env.api('POST', `/api/bookings/${'a'.repeat(64)}/cancel`)).status, 404);
  });

  it('cancel: status cancelled, barber not alerted about a request he never saw, second cancel is 409', async () => {
    const b = await book();
    const t = b.body.manage_token;
    const c = await env.api('POST', `/api/bookings/${t}/cancel`);
    assert.equal(c.status, 200);
    assert.equal(c.body.booking.status, 'cancelled');
    assert.equal((await env.api('GET', `/api/bookings/${t}`)).body.booking.status, 'cancelled');
    const log = await env.pool.query("SELECT to_phone FROM alerts_log WHERE template='booking_cancelled'");
    assert.deepEqual(log.rows, []);
    const again = await env.api('POST', `/api/bookings/${t}/cancel`);
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'invalid_state');
  });

  it('cannot cancel once in the chair or done', async () => {
    const b = await book();
    await env.pool.query("UPDATE bookings SET status='in_chair'");
    assert.equal((await env.api('POST', `/api/bookings/${b.body.manage_token}/cancel`)).status, 409);
    await env.pool.query("UPDATE bookings SET status='done'");
    assert.equal((await env.api('POST', `/api/bookings/${b.body.manage_token}/cancel`)).status, 409);
  });

  it('a cancelled slot can be booked again', async () => {
    const a = await book();
    await env.api('POST', `/api/bookings/${a.body.manage_token}/cancel`);
    assert.equal((await book({ phone: '0551112222' })).status, 201);
  });
});

describe('/api/me', () => {
  const H = (t) => ({ 'x-customer-token': t });
  const insertBooking = (customerToken, barberId, date, status, start = 540) =>
    env.pool.query(
      `INSERT INTO bookings (customer_id, barber_id, service_id, date, start_min, duration_min, price_pesewas, status, manage_token)
       SELECT c.id, $2, $3, $4, $5, 35, 4000, $6, encode(sha256(random()::text::bytea), 'hex') FROM customers c WHERE c.token=$1`,
      [customerToken, barberId, haircut, date, start, status],
    );

  it('recommendation is null for unknown token, missing header and no history', async () => {
    assert.deepEqual((await env.api('GET', '/api/me/recommendation')).body, { barber_id: null, reason: null });
    assert.deepEqual((await env.api('GET', '/api/me/recommendation', { headers: H('f'.repeat(64)) })).body, { barber_id: null, reason: null });
    const c = await book();
    await env.api('POST', `/api/bookings/${c.body.manage_token}/cancel`);
    const r = await env.api('GET', '/api/me/recommendation', { headers: H(c.body.customer_token) });
    assert.deepEqual(r.body, { barber_id: null, reason: null }); // only a cancelled booking
  });

  it('most_booked when there is no completed visit; ties go to the most recent', async () => {
    const c = await book(); // kojo, requested
    const t = c.body.customer_token;
    let r = await env.api('GET', '/api/me/recommendation', { headers: H(t) });
    assert.deepEqual(r.body, { barber_id: kojo, reason: 'most_booked' });
    await insertBooking(t, yaw, '2030-01-09', 'confirmed');
    await insertBooking(t, yaw, '2030-01-10', 'confirmed');
    r = await env.api('GET', '/api/me/recommendation', { headers: H(t) });
    assert.deepEqual(r.body, { barber_id: yaw, reason: 'most_booked' });
    await insertBooking(t, kojo, '2030-01-11', 'confirmed');
    r = await env.api('GET', '/api/me/recommendation', { headers: H(t) }); // 2 each, kojo more recent
    assert.deepEqual(r.body, { barber_id: kojo, reason: 'most_booked' });
  });

  it('last_visit beats most_booked; declined/cancelled/no_show do not count', async () => {
    const c = await book();
    const t = c.body.customer_token;
    await insertBooking(t, yaw, '2030-01-09', 'requested');
    await insertBooking(t, yaw, '2030-01-10', 'requested');
    await insertBooking(t, kojo, '2029-12-01', 'done');
    let r = await env.api('GET', '/api/me/recommendation', { headers: H(t) });
    assert.deepEqual(r.body, { barber_id: kojo, reason: 'last_visit' });
    await insertBooking(t, yaw, '2029-12-20', 'done'); // later visit
    r = await env.api('GET', '/api/me/recommendation', { headers: H(t) });
    assert.deepEqual(r.body, { barber_id: yaw, reason: 'last_visit' });
    await insertBooking(t, sam, '2029-12-25', 'done'); // walk-in chair never recommended
    r = await env.api('GET', '/api/me/recommendation', { headers: H(t) });
    assert.deepEqual(r.body, { barber_id: yaw, reason: 'last_visit' });
  });

  it('recommendation ignores inactive barbers', async () => {
    const c = await book();
    const t = c.body.customer_token;
    await insertBooking(t, yaw, '2029-12-20', 'done');
    await env.pool.query('UPDATE barbers SET active=false WHERE id=$1', [yaw]);
    try {
      const r = await env.api('GET', '/api/me/recommendation', { headers: H(t) });
      assert.deepEqual(r.body, { barber_id: kojo, reason: 'most_booked' });
    } finally {
      await env.pool.query('UPDATE barbers SET active=true WHERE id=$1', [yaw]);
    }
  });

  it('GET /api/me/bookings needs a valid token and returns only own bookings with manage tokens', async () => {
    assert.equal((await env.api('GET', '/api/me/bookings')).status, 401);
    assert.equal((await env.api('GET', '/api/me/bookings', { headers: H('f'.repeat(64)) })).status, 401);
    const a = await book();
    await book({ phone: '0551112222', name: 'Kofi Other', start_min: 620 });
    const r = await env.api('GET', '/api/me/bookings', { headers: H(a.body.customer_token) });
    assert.equal(r.status, 200);
    assert.equal(r.body.bookings.length, 1);
    assert.equal(r.body.bookings[0].manage_token, a.body.manage_token);
    assert.equal(r.body.customer.name, 'Ama Owusu');
  });
});

describe('app plumbing', () => {
  it('unknown /api routes give a JSON 404', async () => {
    const r = await env.api('GET', '/api/nope');
    assert.equal(r.status, 404);
    assert.equal(r.body.error.code, 'not_found');
  });

  it('serves the customer page and falls back to it for SPA routes', async () => {
    const a = await env.api('GET', '/');
    assert.equal(a.status, 200);
    assert.match(a.body, /<html/);
    const b = await env.api('GET', '/book/some/route');
    assert.equal(b.status, 200);
    assert.match(b.body, /<html/);
  });

  it('sets security headers and hides x-powered-by', async () => {
    const r = await env.api('GET', '/api/health');
    assert.ok(r.headers.get('content-security-policy'));
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-powered-by'), null);
  });

  it('SQL injection attempts in inputs are inert', async () => {
    const r = await book({ name: "Robert'); DROP TABLE bookings;--" });
    assert.equal(r.status, 201);
    assert.equal((await env.pool.query('SELECT count(*) FROM bookings')).rows[0].count, 1);
    assert.equal(r.body.booking.customer.name, "Robert'); DROP TABLE bookings;--");
  });
});
