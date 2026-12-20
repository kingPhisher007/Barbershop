import { Router } from 'express';
import { withTx } from '../db.js';
import { badRequest, conflict, notFound } from '../middleware/errors.js';
import * as V from '../middleware/validate.js';
import { getSetting } from '../services/catalog.js';
import { createClerkBarbersRouter } from './clerk-barbers.js';
import { createClerkBookingsRouter } from './clerk-bookings.js';
import { actorOf, listAudit, recordAudit } from '../services/audit.js';
import { getQueue, isDue } from '../services/queue.js';
import { minutesOfDay, todayStr } from '../util/dates.js';

const entryView = (e) => ({
  kind: e.kind, id: e.id, name: e.name, phone: e.phone, status: e.status, key_min: e.key_min,
  ...(e.kind === 'booking'
    ? { start_min: e.start_min, start_label: e.start_label, duration_min: e.duration_min }
    : { arrival_label: e.arrival_label }),
});

async function lockActiveBarber(db, barberId) {
  const r = await db.query('SELECT * FROM barbers WHERE id=$1 AND active FOR UPDATE', [barberId]);
  if (!r.rowCount) throw notFound('Barber not found');
  return r.rows[0];
}

/** Mounted at /api/clerk behind guard('clerk', 'admin'). */
export function createClerkRouter(ctx) {
  const { pool, alerts, events } = ctx;
  const r = Router();
  r.use(createClerkBookingsRouter(ctx));
  r.use(createClerkBarbersRouter(ctx));

  async function queueView(db, barber, date) {
    const q = await getQueue(db, barber.id, date, ctx.now());
    const pending = await db.query("SELECT count(*) AS n FROM bookings WHERE barber_id=$1 AND date=$2 AND status='requested'", [barber.id, date]);
    return {
      barber: { id: barber.id, display_name: barber.display_name, avg_cut_min: barber.avg_cut_min, is_walkin_chair: barber.is_walkin_chair },
      in_chair: q.in_chair.map(entryView),
      waiting: q.waiting.map(entryView),
      next_up: q.waiting[0] ? entryView(q.waiting[0]) : null,
      next_up_due: q.waiting[0] ? date === todayStr(ctx.now()) && isDue(q.waiting[0], minutesOfDay(ctx.now())) : false,
      pending_requests: pending.rows[0].n,
    };
  }

  const announce = (barberId, date, extra = null) => {
    if (extra) events.publish('booking_updated', { barber_id: barberId, ...extra }, { barberId });
    events.publish('queue_changed', { barber_id: barberId, date }, { barberId });
  };

  r.get('/history', async (req, res) => {
    const limit = V.int(req.query.limit ?? 200, 'limit', { min: 1, max: 500 });
    res.json({ history: await listAudit(pool, { limit }) });
  });

  r.get('/board', async (req, res) => {
    const date = req.query.date === undefined ? todayStr(ctx.now()) : V.date(req.query.date, 'date');
    const { rows } = await pool.query('SELECT * FROM barbers WHERE active ORDER BY sort, id');
    const barbers = await Promise.all(rows.map((b) => queueView(pool, b, date)));
    res.json({ date, barbers });
  });

  r.post('/walkins', async (req, res) => {
    const b = V.bodyObject(req);
    const name = V.str(b.name, 'name', { min: 1, max: 60 });
    const phone = V.optionalPhone(b.phone, 'phone') ?? null;
    const today = todayStr(ctx.now());
    const out = await withTx(pool, async (db) => {
      let barberId;
      if (b.barber_id !== undefined && b.barber_id !== null) barberId = V.id(b.barber_id, 'barber_id');
      else {
        const c = await db.query('SELECT id FROM barbers WHERE is_walkin_chair AND active');
        if (!c.rowCount) throw conflict('no_walkin_chair', 'No walk-in chair is set; choose a barber_id');
        barberId = c.rows[0].id;
      }
      const barber = await lockActiveBarber(db, barberId);
      // created_at is the arrival time that orders the queue; use the app clock so it is consistent with `today`.
      const ins = await db.query(
        'INSERT INTO walkins (name, phone, barber_id, date, created_at) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [name, phone, barber.id, today, ctx.now()],
      );
      await recordAudit(db, actorOf(req.user), {
        action: 'walkin_added', barberId: barber.id, summary: `${req.user.name} added walk-in ${name} to ${barber.display_name}'s queue`,
      });
      return { barber, id: ins.rows[0].id };
    });
    announce(out.barber.id, today);
    const view = await queueView(pool, out.barber, today);
    const entry = [...view.waiting, ...view.in_chair].find((e) => e.kind === 'walkin' && e.id === out.id);
    res.status(201).json({ walkin: entry, position: view.waiting.findIndex((e) => e === entry || (e.kind === 'walkin' && e.id === out.id)) + 1, queue: view });
  });

  /**
   * "Next": finish whoever is in the chair, put the first waiting person in it, tell the one after them.
   * A booked customer is neither called nor told to come long before their time: the chair is then left empty (the clerk
   * can still seat someone who came early with POST /bookings/:id/status in_chair).
   * Optional body {expected_in_chair: {kind, id} | null}: if given and it does not match who is in the chair now
   * (a second clerk or a double tap got there first) nothing changes and the answer is 409 stale_queue.
   */
  r.post('/barbers/:id/next', async (req, res) => {
    const barberId = V.id(req.params.id, 'id');
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    let expected;
    if ('expected_in_chair' in body) {
      const e = body.expected_in_chair;
      if (e === null) expected = null;
      else {
        if (typeof e !== 'object' || Array.isArray(e)) throw badRequest('expected_in_chair must be null or {kind, id}', 'expected_in_chair');
        expected = { kind: V.oneOf(e.kind, 'expected_in_chair.kind', ['booking', 'walkin']), id: V.id(e.id, 'expected_in_chair.id') };
      }
    }
    const now = ctx.now();
    const today = todayStr(now);
    const shop = (await getSetting(pool, 'shop_name', null)) ?? ctx.config.shopName;

    const out = await withTx(pool, async (db) => {
      const barber = await lockActiveBarber(db, barberId);
      const q = await getQueue(db, barber.id, today, now);
      if (expected !== undefined) {
        const cur = q.in_chair[0] ?? null;
        const same = expected === null ? cur === null : cur && cur.kind === expected.kind && cur.id === expected.id;
        if (!same) throw conflict('stale_queue', 'The chair changed since you loaded the board; refresh and try again');
      }
      const completed = [];
      for (const e of q.in_chair) {
        const table = e.kind === 'booking' ? 'bookings' : 'walkins';
        await db.query(`UPDATE ${table} SET status='done'${e.kind === 'booking' ? ', updated_at=now()' : ''} WHERE id=$1`, [e.id]);
        completed.push(e);
      }
      const nowMin = minutesOfDay(now);
      const promoted = q.waiting[0] && isDue(q.waiting[0], nowMin) ? q.waiting[0] : null;
      const second = promoted ? q.waiting[1] : null;
      const after = second && isDue(second, nowMin + (promoted.duration_min ?? barber.avg_cut_min)) ? second : null;
      if (promoted?.kind === 'booking') {
        await db.query("UPDATE bookings SET status='in_chair', updated_at=$2 WHERE id=$1", [promoted.id, now]);
      } else if (promoted) {
        await db.query("UPDATE walkins SET status='in_chair', called_at=$2 WHERE id=$1", [promoted.id, now]);
      }
      const said = [completed.length && `finished ${completed.map((e) => e.name).join(', ')}`, promoted ? `now ${promoted.name}` : 'chair now empty'].filter(Boolean).join(', ');
      await recordAudit(db, actorOf(req.user), {
        action: 'queue_next', barberId: barber.id, summary: `${req.user.name} pressed Next for ${barber.display_name}: ${said}`,
      });
      return { barber, completed, promoted: promoted ?? null, after: after ?? null };
    });

    // After commit: the alert and live events cannot fail the request.
    let told = false;
    if (out.after) {
      told = (await alerts.notify('you_are_next', out.after.phone, { name: out.after.name, barber: out.barber.display_name, shop }))?.status === 'sent';
    }
    for (const e of out.completed) if (e.kind === 'booking') announce(barberId, today, { booking_id: e.id, status: 'done' });
    if (out.promoted?.kind === 'booking') announce(barberId, today, { booking_id: out.promoted.id, status: 'in_chair' });
    announce(barberId, today);

    res.json({
      completed: out.completed.map((e) => ({ kind: e.kind, id: e.id, name: e.name })),
      now_in_chair: out.promoted ? { kind: out.promoted.kind, id: out.promoted.id, name: out.promoted.name } : null,
      alerted_next: out.after ? { kind: out.after.kind, id: out.after.id, name: out.after.name, alerted: told } : null,
      queue: await queueView(pool, out.barber, today),
    });
  });

  // Allowed moves for a booking, by requested status: {to: [from...]}
  const BOOKING_MOVES = { in_chair: ['confirmed'], done: ['in_chair'], no_show: ['confirmed'] };
  const WALKIN_MOVES = { in_chair: ['waiting'], left: ['waiting', 'in_chair'], done: ['in_chair'] };

  r.post('/bookings/:id/status', async (req, res) => {
    const id = V.id(req.params.id, 'id');
    const b = V.bodyObject(req);
    const status = V.oneOf(b.status, 'status', Object.keys(BOOKING_MOVES));
    const today = todayStr(ctx.now());
    const first = await pool.query('SELECT barber_id FROM bookings WHERE id=$1', [id]);
    if (!first.rowCount) throw notFound('Booking not found');

    const row = await withTx(pool, async (db) => {
      await lockActiveBarber(db, first.rows[0].barber_id); // same order as /next: barber row first
      const q = await db.query(
        'SELECT b.id, b.status, b.date, b.start_min, b.barber_id, c.name AS customer_name FROM bookings b JOIN customers c ON c.id=b.customer_id WHERE b.id=$1 FOR UPDATE OF b',
        [id],
      );
      const cur = q.rows[0];
      if (!cur) throw notFound('Booking not found');
      if (!BOOKING_MOVES[status].includes(cur.status)) throw conflict('invalid_state', `A booking that is ${cur.status} cannot be set to ${status}`);
      if (status === 'in_chair') {
        if (cur.date !== today) throw conflict('invalid_state', 'Only today\'s bookings can be put in the chair');
        const busy = await getQueue(db, cur.barber_id, today, ctx.now());
        if (busy.in_chair.length) throw conflict('chair_occupied', 'Someone is already in this chair; press next or finish them first');
      }
      if (status === 'no_show' && (cur.date > today || (cur.date === today && cur.start_min > minutesOfDay(ctx.now())))) {
        throw conflict('too_early', 'This booking has not started yet. Cancel it instead if the customer is not coming.');
      }
      await db.query('UPDATE bookings SET status=$1, updated_at=$3 WHERE id=$2', [status, id, ctx.now()]);
      await recordAudit(db, actorOf(req.user), {
        action: 'booking_status', barberId: cur.barber_id, bookingId: id, summary: `${req.user.name} set ${cur.customer_name}'s booking to ${status.replace('_', ' ')}`,
      });
      return { ...cur, status };
    });
    announce(row.barber_id, row.date, { booking_id: row.id, status });
    res.json({ booking: { id: row.id, status, barber_id: row.barber_id, date: row.date } });
  });

  r.post('/walkins/:id/status', async (req, res) => {
    const id = V.id(req.params.id, 'id');
    const b = V.bodyObject(req);
    const status = V.oneOf(b.status, 'status', Object.keys(WALKIN_MOVES));
    const first = await pool.query('SELECT barber_id FROM walkins WHERE id=$1', [id]);
    if (!first.rowCount) throw notFound('Walk-in not found');

    const row = await withTx(pool, async (db) => {
      await lockActiveBarber(db, first.rows[0].barber_id).catch((e) => {
        if (e.status === 404) return null; // barber deactivated since: still let the clerk close the walk-in
        throw e;
      });
      const q = await db.query('SELECT id, status, date, barber_id, name FROM walkins WHERE id=$1 FOR UPDATE', [id]);
      const cur = q.rows[0];
      if (!cur) throw notFound('Walk-in not found');
      if (!WALKIN_MOVES[status].includes(cur.status)) throw conflict('invalid_state', `A walk-in that is ${cur.status} cannot be set to ${status}`);
      if (status === 'in_chair') {
        if (cur.date !== todayStr(ctx.now())) throw conflict('invalid_state', 'Only today\'s walk-ins can be put in the chair');
        const busy = await getQueue(db, cur.barber_id, cur.date, ctx.now());
        if (busy.in_chair.length) throw conflict('chair_occupied', 'Someone is already in this chair; press next or finish them first');
        await db.query("UPDATE walkins SET status='in_chair', called_at=$2 WHERE id=$1", [id, ctx.now()]);
      } else await db.query('UPDATE walkins SET status=$1 WHERE id=$2', [status, id]);
      await recordAudit(db, actorOf(req.user), {
        action: 'walkin_status', barberId: cur.barber_id, summary: `${req.user.name} marked walk-in ${cur.name} as ${status.replace('_', ' ')}`,
      });
      return { ...cur, status };
    });
    announce(row.barber_id, row.date);
    res.json({ walkin: { id: row.id, status, barber_id: row.barber_id, date: row.date } });
  });

  return r;
}
