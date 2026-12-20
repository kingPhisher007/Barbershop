// Clerk control over bookings: the clerk answers requests, moves, cancels and books phone-ins.
// Mounted by createClerkRouter, so every route here is clerk/admin only.
import { Router } from 'express';
import { withTx } from '../db.js';
import { conflict, notFound } from '../middleware/errors.js';
import * as V from '../middleware/validate.js';
import { actorOf, recordAudit } from '../services/audit.js';
import { moveBooking, placeBooking } from '../services/booking-write.js';
import { BOOKING_SELECT, alertVars, barberAlertPhone, serializeBooking } from '../services/bookings.js';
import { assertBookableDate } from '../services/catalog.js';
import { fmtTime, minutesOfDay, todayStr } from '../util/dates.js';

const view = (row) => ({ ...serializeBooking(row), customer: { name: row.customer_name, phone: row.customer_phone } });
const first = (name) => String(name).split(' ')[0];
const when = (row) => `${row.date} at ${fmtTime(row.start_min)}`;

export function createClerkBookingsRouter(ctx) {
  const { pool, alerts, events } = ctx;
  const r = Router();

  /** Tell the screens. The barber hears only about bookings he knows of (confirmed ones); a request is for the clerk. */
  function announce(row, { barberVisible, extraType = null }) {
    const barberId = barberVisible ? row.barber_id : null;
    if (extraType) events.publish(extraType, { booking_id: row.id, barber_id: row.barber_id, date: row.date, start_min: row.start_min }, { barberId });
    events.publish('booking_updated', { booking_id: row.id, barber_id: row.barber_id, status: row.status }, { barberId });
    events.publish('queue_changed', { barber_id: row.barber_id, date: row.date }, { barberId });
  }

  const reasonOf = (b) => (b.reason === undefined ? '' : V.str(b.reason, 'reason', { min: 0, max: 120, allowEmpty: true }));

  r.get('/incoming', async (req, res) => {
    const q = await pool.query(
      `${BOOKING_SELECT} WHERE b.status='requested' AND b.date >= $1 ORDER BY b.date, b.start_min, b.id`,
      [todayStr(ctx.now())],
    );
    res.json({ incoming: q.rows.map(view) });
  });

  r.get('/bookings', async (req, res) => {
    const date = req.query.date === undefined ? todayStr(ctx.now()) : V.date(req.query.date, 'date');
    const q = await pool.query(`${BOOKING_SELECT} WHERE b.date=$1 ORDER BY bar.sort, bar.id, b.start_min, b.id`, [date]);
    res.json({ date, bookings: q.rows.map(view) });
  });

  /** Book on a customer's behalf (a phone call). Confirmed at once. */
  r.post('/bookings', async (req, res) => {
    const b = V.bodyObject(req);
    V.onlyKeys(b, ['barber_id', 'service_id', 'date', 'start_min', 'name', 'phone']);
    const barberId = V.id(b.barber_id, 'barber_id');
    const serviceId = V.id(b.service_id, 'service_id');
    const date = V.date(b.date, 'date');
    const startMin = V.int(b.start_min, 'start_min', { min: 0, max: 1439 });
    const name = V.str(b.name, 'name', { min: 2, max: 60 });
    const phone = V.phone(b.phone, 'phone');
    const now = ctx.now();
    await assertBookableDate(pool, date, now);
    const row = await withTx(pool, async (db) => {
      const placed = await placeBooking(db, { barberId, serviceId, date, startMin, name, phone, now, status: 'confirmed' });
      await recordAudit(db, actorOf(req.user), {
        action: 'booking_created_by_clerk', barberId: placed.barber_id, bookingId: placed.id,
        summary: `${req.user.name} booked ${name} with ${placed.barber_name} on ${when(placed)} (phone-in)`,
      });
      return placed;
    });
    await alerts.notify('booking_confirmed', row.customer_phone, alertVars(row));
    await alerts.notify('booking_forwarded', await barberAlertPhone(pool, row.barber_id).catch(() => null), alertVars(row));
    announce(row, { barberVisible: true, extraType: 'booking_forwarded' });
    res.status(201).json({ booking: view(row) });
  });

  /**
   * One status change on a request/confirmed booking, atomically and with the history line.
   * Locks the barber row first (the same order moveBooking uses), then the booking.
   */
  async function transition(req, id, { from, to, action, summary, check = () => {} }) {
    const f = await pool.query('SELECT barber_id FROM bookings WHERE id=$1', [id]);
    if (!f.rowCount) throw notFound('Booking not found');
    return withTx(pool, async (db) => {
      await db.query('SELECT id FROM barbers WHERE id=$1 FOR UPDATE', [f.rows[0].barber_id]);
      const q = await db.query(`${BOOKING_SELECT} WHERE b.id=$1 FOR UPDATE OF b`, [id]);
      const cur = q.rows[0];
      if (!from.includes(cur.status)) throw conflict('invalid_state', `A booking that is ${cur.status} cannot be ${to}`);
      check(cur);
      await db.query('UPDATE bookings SET status=$1, updated_at=now() WHERE id=$2', [to, id]);
      const row = { ...cur, status: to };
      await recordAudit(db, actorOf(req.user), { action, barberId: row.barber_id, bookingId: row.id, summary: summary(row) });
      return { prev: cur.status, row };
    });
  }

  r.post('/bookings/:id/confirm', async (req, res) => {
    const id = V.id(req.params.id, 'id');
    const { row } = await transition(req, id, {
      from: ['requested'], to: 'confirmed', action: 'booking_confirmed',
      check: (x) => {
        const now = ctx.now();
        const today = todayStr(now);
        if (x.date < today || (x.date === today && x.start_min + x.duration_min <= minutesOfDay(now))) {
          throw conflict('time_passed', 'That time has already passed. Change the time or decline it.');
        }
      },
      summary: (x) => `${req.user.name} confirmed ${x.customer_name}'s booking with ${x.barber_name} on ${when(x)}`,
    });
    await alerts.notify('booking_confirmed', row.customer_phone, alertVars(row));
    await alerts.notify('booking_forwarded', await barberAlertPhone(pool, row.barber_id).catch(() => null), alertVars(row));
    announce(row, { barberVisible: true, extraType: 'booking_forwarded' });
    res.json({ booking: view(row) });
  });

  r.post('/bookings/:id/decline', async (req, res) => {
    const id = V.id(req.params.id, 'id');
    const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const reason = reasonOf(b);
    const { row } = await transition(req, id, {
      from: ['requested'], to: 'declined', action: 'booking_declined',
      summary: (x) => `${req.user.name} declined ${x.customer_name}'s booking with ${x.barber_name} on ${when(x)}${reason ? ` (${reason})` : ''}`,
    });
    await alerts.notify('booking_declined', row.customer_phone, alertVars(row, { reason }));
    announce(row, { barberVisible: false });
    res.json({ booking: view(row) });
  });

  r.post('/bookings/:id/cancel', async (req, res) => {
    const id = V.id(req.params.id, 'id');
    const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const reason = reasonOf(b);
    const { prev, row } = await transition(req, id, {
      from: ['requested', 'confirmed'], to: 'cancelled', action: 'booking_cancelled',
      summary: (x) => `${req.user.name} cancelled ${x.customer_name}'s booking with ${x.barber_name} on ${when(x)}${reason ? ` (${reason})` : ''}`,
    });
    await alerts.notify('booking_cancelled_by_shop', row.customer_phone, alertVars(row, { reason }));
    if (prev === 'confirmed') {
      await alerts.notify('booking_removed', await barberAlertPhone(pool, row.barber_id).catch(() => null), alertVars(row));
    }
    announce(row, { barberVisible: prev === 'confirmed' });
    res.json({ booking: view(row) });
  });

  r.post('/bookings/:id/reschedule', async (req, res) => {
    const id = V.id(req.params.id, 'id');
    const b = V.bodyObject(req);
    V.onlyKeys(b, ['barber_id', 'date', 'start_min']);
    const barberId = b.barber_id === undefined ? undefined : V.id(b.barber_id, 'barber_id');
    const date = b.date === undefined ? undefined : V.date(b.date, 'date');
    const startMin = V.int(b.start_min, 'start_min', { min: 0, max: 1439 });
    const now = ctx.now();
    if (date) await assertBookableDate(pool, date, now);

    const { before, after } = await withTx(pool, async (db) => {
      const moved = await moveBooking(db, id, { barberId, date, startMin, now });
      const { before: bf, after: af } = moved;
      const barberChanged = bf.barber_id !== af.barber_id;
      await recordAudit(db, actorOf(req.user), {
        action: 'booking_rescheduled', barberId: af.barber_id, bookingId: id,
        summary: `${req.user.name} moved ${first(bf.customer_name)}'s ${fmtTime(bf.start_min)}${barberChanged ? ` ${bf.barber_name}` : ''} to ${barberChanged ? `${af.barber_name}, ` : ''}${bf.date === af.date ? '' : `${af.date} `}${fmtTime(af.start_min)}`,
      });
      return moved;
    });

    if (after.status === 'confirmed') {
      await alerts.notify('booking_rescheduled', after.customer_phone, alertVars(after));
      const toNew = await barberAlertPhone(pool, after.barber_id).catch(() => null);
      if (before.barber_id !== after.barber_id) {
        await alerts.notify('booking_forwarded', toNew, alertVars(after));
        await alerts.notify('booking_removed', await barberAlertPhone(pool, before.barber_id).catch(() => null), alertVars(before));
      } else {
        await alerts.notify('booking_moved', toNew, alertVars(after));
      }
    }
    const visible = after.status === 'confirmed';
    if (before.barber_id !== after.barber_id) announce({ ...before, status: before.status }, { barberVisible: visible });
    announce(after, { barberVisible: visible, extraType: visible ? 'booking_forwarded' : null });
    res.json({ booking: view(after) });
  });

  return r;
}
