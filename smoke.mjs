// Full use-case check for the barber app: customer, barber and clerk, against any running copy.
//
//   BASE=https://barbershop-5bnm.onrender.com STAFF_PASSWORD='the-seed-password' node smoke.mjs
//
// Needs Node 22 and nothing else. Safe on a live site: every record it makes is named "SMOKE TEST",
// the booking is cancelled at the end, the walk-ins use the walk-in chair (never a real barber's queue),
// and it skips the queue part if that chair already has real people in it.
// Optional: BARBER_LOGIN (default kojo), CLERK_LOGIN (default clerk).

const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/$/, '');
const PASSWORD = process.env.STAFF_PASSWORD || '';
const BARBER_LOGIN = process.env.BARBER_LOGIN || 'kojo';
const CLERK_LOGIN = process.env.CLERK_LOGIN || 'clerk';
if (!PASSWORD) { console.error('Set STAFF_PASSWORD to the password you used when you ran the seed.'); process.exit(2); }

let passed = 0, failed = 0, skipped = 0;
const ok = (m) => { passed++; console.log(`  ok    ${m}`); };
const bad = (m, extra) => { failed++; console.log(`  FAIL  ${m}${extra ? '  -> ' + extra : ''}`); };
const skip = (m) => { skipped++; console.log(`  skip  ${m}`); };
const check = (cond, m, extra) => (cond ? ok(m) : bad(m, extra));
const section = (t) => console.log(`\n${t}`);

class Session {
  constructor(name) { this.name = name; this.cookie = ''; this.customerToken = ''; }
  async call(method, path, body, { staff = true } = {}) {
    const headers = { 'content-type': 'application/json' };
    if (this.cookie) headers.cookie = this.cookie;
    if (staff && method !== 'GET') headers['x-requested-with'] = 'barber-app';
    if (this.customerToken) headers['x-customer-token'] = this.customerToken;
    let res;
    try {
      res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(90000) });
    } catch (e) { return { status: 0, json: null, error: e.message }; }
    const set = res.headers.getSetCookie?.() || [];
    for (const c of set) {
      const [pair] = c.split(';');
      const [k, v] = pair.split('=');
      if (k === 'barber_session') this.cookie = v ? `${k}=${v}` : '';
    }
    let json = null;
    try { json = await res.json(); } catch { /* no body */ }
    return { status: res.status, json };
  }
  login(login, password) { return this.call('POST', '/api/auth/login', { login, password }); }
}

const errCode = (r) => r.json?.error?.code;
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Accra' });
const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

console.log(`Testing ${BASE}`);
console.log('(a site that was asleep can take up to a minute to answer the first request)');

// ---------------- customer ----------------
section('CUSTOMER');
const cust = new Session('customer');
const health = await cust.call('GET', '/api/health');
if (health.status !== 200) { bad('site answers /api/health', `status ${health.status} ${health.error || ''}`); console.log('\nCannot reach the site, stopping.'); process.exit(1); }
check(health.json?.status === 'ok' && health.json?.db === true, 'site and database are healthy');

const shop = await cust.call('GET', '/api/shop');
check(shop.status === 200 && !!shop.json?.name, `shop info loads (${shop.json?.name})`);
const barbers = await cust.call('GET', '/api/barbers');
const list = barbers.json?.barbers || [];
check(barbers.status === 200 && list.length >= 1, `barbers list loads (${list.length} barbers)`, `status ${barbers.status}`);
const bookable = list.filter((b) => !b.is_walkin_chair);
if (!bookable.length) { bad('there is a barber customers can book'); process.exit(1); }
const barber = bookable.find((b) => b.display_name.toLowerCase().includes(BARBER_LOGIN)) || bookable[0];
const services = await cust.call('GET', `/api/services?barber_id=${barber.id}`);
const svc = services.json?.services?.[0];
check(!!svc, `services load for ${barber.display_name} (${svc?.name}, ${svc?.price_label})`);

let day = null, slots = [];
for (let i = 0; i < 10 && !slots.length; i++) {
  const d = addDays(today(), i);
  const r = await cust.call('GET', `/api/barbers/${barber.id}/slots?date=${d}&service_id=${svc.id}`);
  const free = (r.json?.slots || []).filter((s) => s.available);
  if (free.length >= 2) { day = d; slots = free; }
}
check(slots.length >= 2, `found open times for ${barber.display_name}` + (day ? ` on ${day}` : ''), 'no day in the next 10 has two free slots; check the barber hours');
if (slots.length < 2) process.exit(1);

// Barber live feed: listen before the booking is made
const barberS = new Session('barber');
const bl = await barberS.login(BARBER_LOGIN, PASSWORD);
let sawLive = false, abort = new AbortController();
if (bl.status === 200) {
  fetch(BASE + '/api/events', { headers: { cookie: barberS.cookie }, signal: abort.signal }).then(async (res) => {
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
    for (;;) { const { value, done } = await reader.read(); if (done) break; buf += dec.decode(value); if (buf.includes('booking_requested')) { sawLive = true; } }
  }).catch(() => {});
  await new Promise((r) => setTimeout(r, 1500));
}

const bad1 = await cust.call('POST', '/api/bookings', { barber_id: barber.id, service_id: svc.id, date: day, start_min: slots[0].start_min, name: 'SMOKE TEST', phone: '123' }, { staff: false });
check(bad1.status === 400, 'a bad phone number is refused with a clear error', `status ${bad1.status}`);

const slot = slots[0];
const b1 = await cust.call('POST', '/api/bookings', { barber_id: barber.id, service_id: svc.id, date: day, start_min: slot.start_min, name: 'SMOKE TEST One', phone: '0240000001' }, { staff: false });
check(b1.status === 201 && b1.json?.booking?.status === 'requested', `booked ${slot.label} on ${day}: request sent to the barber`, `status ${b1.status} ${errCode(b1) || ''}`);
if (b1.status !== 201) process.exit(1);
cust.customerToken = b1.json.customer_token;
const token1 = b1.json.manage_token, id1 = b1.json.booking.id;

const dbl = await cust.call('POST', '/api/bookings', { barber_id: barber.id, service_id: svc.id, date: day, start_min: slot.start_min, name: 'SMOKE TEST Two', phone: '0240000002' }, { staff: false });
check(dbl.status === 409 && errCode(dbl) === 'slot_unavailable', 'the same time cannot be booked twice');

const st1 = await cust.call('GET', `/api/bookings/${token1}`);
check(st1.json?.booking?.status === 'requested', 'tracking link shows "requested"');
const mine = await cust.call('GET', '/api/me/bookings', undefined, { staff: false });
check(mine.status === 200, 'customer "my bookings" works');

const second = slots.find((s) => s.start_min >= slot.start_min + 2 * 35 + 10) || slots[slots.length - 1];
let id2 = null, token2 = null;
if (second && second.start_min !== slot.start_min) {
  const b2 = await cust.call('POST', '/api/bookings', { barber_id: barber.id, service_id: svc.id, date: day, start_min: second.start_min, name: 'SMOKE TEST Three', phone: '0240000003' }, { staff: false });
  if (b2.status === 201) { id2 = b2.json.booking.id; token2 = b2.json.manage_token; ok(`second booking at ${second.label} (to be declined)`); } else bad('second booking', `status ${b2.status} ${errCode(b2) || ''}`);
}

// ---------------- barber ----------------
section(`BARBER (${BARBER_LOGIN})`);
const wrong = await new Session('x').login(BARBER_LOGIN, 'definitely-wrong-password');
check(wrong.status === 401, 'wrong password is refused');
check(bl.status === 200 && bl.json?.user?.role === 'barber', 'barber signs in', `status ${bl.status}; check STAFF_PASSWORD is the seed password for the LIVE site`);
if (bl.status !== 200) { console.log('\nCannot sign in as the barber, stopping.'); process.exit(1); }
const noCsrf = await fetch(BASE + `/api/barber/bookings/${id1}/confirm`, { method: 'POST', headers: { cookie: barberS.cookie } });
check(noCsrf.status === 403, 'a staff action without the safety header is blocked');
const clerkTry = await barberS.call('GET', '/api/clerk/board');
check(clerkTry.status === 403, 'a barber cannot open the clerk board');

await new Promise((r) => setTimeout(r, 1500));
check(sawLive, 'the barber screen got the new booking live (no refresh)');
abort.abort();

const reqs = await barberS.call('GET', '/api/barber/requests');
check(reqs.status === 200 && reqs.json?.requests?.some((b) => b.id === id1 && b.customer?.phone), 'the request is in the barber\'s list, with the customer\'s name and phone');
const dayList = await barberS.call('GET', `/api/barber/bookings?date=${day}`);
check(dayList.json?.bookings?.some((b) => b.id === id1 && b.customer?.phone), 'the day list shows it');
const conf = await barberS.call('POST', `/api/barber/bookings/${id1}/confirm`, {});
check(conf.status === 200 && conf.json?.booking?.status === 'confirmed', 'barber confirms the booking');
const conf2 = await barberS.call('POST', `/api/barber/bookings/${id1}/confirm`, {});
check(conf2.status === 409, 'confirming twice is refused');
if (id2) {
  const dec = await barberS.call('POST', `/api/barber/bookings/${id2}/decline`, {});
  check(dec.status === 200 && dec.json?.booking?.status === 'declined', 'barber declines the second request');
  const s2 = await cust.call('GET', `/api/bookings/${token2}`);
  check(s2.json?.booking?.status === 'declined', 'customer\'s tracking link shows "declined"');
}
const st2 = await cust.call('GET', `/api/bookings/${token1}`);
check(st2.json?.booking?.status === 'confirmed', 'customer\'s tracking link now shows "confirmed"');
const prof = await barberS.call('GET', '/api/barber/profile');
check(prof.status === 200, 'barber profile loads');

// ---------------- clerk ----------------
section(`CLERK (${CLERK_LOGIN})`);
const clerk = new Session('clerk');
const cl = await clerk.login(CLERK_LOGIN, PASSWORD);
check(cl.status === 200 && ['clerk', 'admin'].includes(cl.json?.user?.role), 'clerk signs in', `status ${cl.status}`);
if (cl.status === 200) {
  const board = await clerk.call('GET', '/api/clerk/board');
  check(board.status === 200 && board.json?.barbers?.length >= 1, `board loads (${board.json?.barbers?.length} barbers)`);
  const chair = board.json?.barbers?.find((b) => b.barber.is_walkin_chair);
  const kojo = board.json?.barbers?.find((b) => b.barber.id === barber.id);
  if (day === today()) check(kojo?.waiting?.some((e) => e.id === id1 && e.kind === 'booking'), 'the confirmed booking is in that barber\'s waiting list');
  else skip(`booking is for ${day}, not today, so it is not on today's board (expected)`);

  if (!chair) skip('no walk-in chair is set, skipping walk-in queue steps');
  else if (chair.in_chair.length || chair.waiting.length) skip('the walk-in chair already has real people in it, skipping the queue steps so nobody is disturbed');
  else {
    const w1 = await clerk.call('POST', '/api/clerk/walkins', { name: 'SMOKE TEST Walk A', phone: '0240000004' });
    const w2 = await clerk.call('POST', '/api/clerk/walkins', { name: 'SMOKE TEST Walk B', phone: '0240000005' });
    check(w1.status === 201 && w2.status === 201 && w2.json?.position === 2, 'two walk-ins added (second is 2nd in line)', `status ${w1.status}/${w2.status} ${errCode(w1) || ''}`);
    const n1 = await clerk.call('POST', `/api/clerk/barbers/${chair.barber.id}/next`, { expected_in_chair: null });
    check(n1.status === 200 && n1.json?.now_in_chair?.name === 'SMOKE TEST Walk A', 'Next puts the first person in the chair');
    check(n1.json?.alerted_next?.alerted === true, '"you\'re next" alert goes to the second person');
    const stale = await clerk.call('POST', `/api/clerk/barbers/${chair.barber.id}/next`, { expected_in_chair: null });
    check(stale.status === 409 && errCode(stale) === 'stale_queue', 'a stale double-tap on Next is refused');
    const n2 = await clerk.call('POST', `/api/clerk/barbers/${chair.barber.id}/next`, { expected_in_chair: { kind: 'walkin', id: w1.json.walkin.id } });
    check(n2.status === 200 && n2.json?.now_in_chair?.name === 'SMOKE TEST Walk B' && n2.json?.completed?.[0]?.name === 'SMOKE TEST Walk A', 'Next finishes the first and calls the second');
    const n3 = await clerk.call('POST', `/api/clerk/barbers/${chair.barber.id}/next`, { expected_in_chair: { kind: 'walkin', id: w2.json.walkin.id } });
    check(n3.status === 200 && !n3.json?.now_in_chair, 'Next finishes the last one and leaves the chair empty');
  }
  await clerk.call('POST', '/api/auth/logout', {});
  const after = await clerk.call('GET', '/api/clerk/board');
  check(after.status === 401, 'after sign out the clerk board is closed');
}

// ---------------- customer cancels, cleanup ----------------
section('CLEAN UP');
const canc = await cust.call('POST', `/api/bookings/${token1}/cancel`, {}, { staff: false });
check(canc.status === 200 && canc.json?.booking?.status === 'cancelled', 'customer cancels their confirmed booking from the tracking link');
const gone = await cust.call('GET', `/api/bookings/${token1}`);
check(gone.json?.booking?.status === 'cancelled', 'tracking link shows "cancelled"');
await barberS.call('POST', '/api/auth/logout', {});

console.log(`\n${passed} passed, ${failed} failed${skipped ? `, ${skipped} skipped` : ''}`);
process.exit(failed ? 1 : 0);
