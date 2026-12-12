import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { withTx } from '../db.js';
import { HttpError, conflict, notFound } from '../middleware/errors.js';
import * as V from '../middleware/validate.js';
import { BOOKING_SELECT, alertVars, serializeBooking } from '../services/bookings.js';
import { slotsFor } from '../services/availability.js';
import { assertBookableDate, loadBarber, loadService, walkinChairError } from '../services/catalog.js';
import { aheadOfBooking } from '../services/queue.js';
import { serviceDuration } from '../services/slots.js';
import { fmtTime, todayStr } from '../util/dates.js';

const TOKEN_RE = /^[0-9a-f]{64}$/;

async function barberAlertPhone(db, barberId) {
  const r = await db.query(
    'SELECT COALESCE(s.phone, b.public_phone) AS phone FROM barbers b JOIN staff s ON s.id = b.staff_id WHERE b.id=$1',
    [barberId],
  );
  return r.rows[0]?.phone ?? null;
}

/** POST /api/bookings, GET /api/bookings/:manage_token, POST /api/bookings/:manage_token/cancel */
export function createBookingsRouter(ctx) {
  const { pool, config, alerts, events } = ctx;
  const r = Router();

  const createLimiter = rateLimit({
    windowMs: config.bookingRateWindowMs,
    limit: config.bookingRateMax,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res, next) => next(new HttpError(429, 'rate_limited', 'Too many booking attempts, please try again later')),
  });

  r.post('/bookings', createLimiter, async (req, res) => {
    const b = V.bodyObject(req);
    const barberId = V.id(b.barber_id, 'barber_id');
    const serviceId = V.id(b.service_id, 'service_id');
    const date = V.date(b.date, 'date');
    const startMin = V.int(b.start_min, 'start_min', { min: 0, max: 1439 });
    const name = V.str(b.name, 'name', { min: 2, max: 60 });
    const phone = V.phone(b.phone, 'phone');
    const now = ctx.now();
    await assertBookableDate(pool, date, now);

    const row = await withTx(pool, async (db) => {
      // Serialise all bookings for this barber: lock the barber row, then re-check availability.
      const barber = await loadBarber(db, barberId, { lock: true });
      if (barber.is_walkin_chair) throw walkinChairError();
      const service = await loadService(db, serviceId);
      const duration = serviceDuration(service, barber);
      const slots = await slotsFor(db, barber, duration, date, now);
      const slot = slots.find((s) => s.start_min === startMin);
      if (!slot || !slot.available) throw conflict('slot_unavailable', 'That time is no longer available, please pick another slot');

      const cust = await db.query(
        `INSERT INTO customers (name, phone, token) VALUES ($1,$2,$3)
         ON CONFLICT (phone) DO UPDATE SET name = EXCLUDED.name RETURNING id, token`,
        [name, phone, randomBytes(32).toString('hex')],
      );
      const ins = await db.query(
        `INSERT INTO bookings (customer_id, barber_id, service_id, date, start_min, duration_min, price_pesewas, manage_token)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [cust.rows[0].id, barber.id, service.id, date, startMin, duration, service.price_pesewas, randomBytes(32).toString('hex')],
      );
      const full = await db.query(`${BOOKING_SELECT} WHERE b.id=$1`, [ins.rows[0].id]);
      return { ...full.rows[0], customer_token: cust.rows[0].token };
    });

    // After commit: alert the barber and push live events. Neither can fail the request.
    const to = await barberAlertPhone(pool, row.barber_id).catch(() => null);
    await alerts.notify('booking_requested', to, alertVars(row));
    events.publish('booking_requested', { booking_id: row.id, barber_id: row.barber_id, date: row.date, start_min: row.start_min }, { barberId: row.barber_id });
    events.publish('queue_changed', { barber_id: row.barber_id, date: row.date }, { barberId: row.barber_id });

    res.status(201).json({ booking: serializeBooking(row), manage_token: row.manage_token, customer_token: row.customer_token });
  });

  async function byToken(db, token, { lock = false } = {}) {
    if (!TOKEN_RE.test(token)) throw notFound('Booking not found');
    const q = await db.query(`${BOOKING_SELECT} WHERE b.manage_token=$1 ${lock ? 'FOR UPDATE OF b' : ''}`, [token]);
    if (!q.rowCount) throw notFound('Booking not found');
    return q.rows[0];
  }

  r.get('/bookings/:token', async (req, res) => {
    const row = await byToken(pool, req.params.token);
    const now = ctx.now();
    const { ahead, est_wait_min } = await aheadOfBooking(pool, { ...row, id: row.id }, row.avg_cut_min, todayStr(now));
    res.json({
      booking: {
        ...serializeBooking(row),
        arrive_by_min: row.start_min - 5,
        arrive_by: fmtTime(row.start_min - 5),
        estimated_done_min: row.start_min + row.duration_min,
        estimated_done: fmtTime(row.start_min + row.duration_min),
        ahead,
        est_wait_min,
      },
    });
  });

  r.post('/bookings/:token/cancel', async (req, res) => {
    const row = await withTx(pool, async (db) => {
      const cur = await byToken(db, req.params.token, { lock: true });
      if (!['requested', 'confirmed'].includes(cur.status)) {
        throw conflict('invalid_state', `A booking that is ${cur.status} cannot be cancelled`);
      }
      await db.query("UPDATE bookings SET status='cancelled', updated_at=now() WHERE id=$1", [cur.id]);
      return { ...cur, status: 'cancelled' };
    });
    const to = await barberAlertPhone(pool, row.barber_id).catch(() => null);
    await alerts.notify('booking_cancelled', to, alertVars(row));
    events.publish('booking_updated', { booking_id: row.id, barber_id: row.barber_id, status: 'cancelled' }, { barberId: row.barber_id });
    events.publish('queue_changed', { barber_id: row.barber_id, date: row.date }, { barberId: row.barber_id });
    res.json({ booking: serializeBooking(row) });
  });

  return r;
}
