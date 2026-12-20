import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { withTx } from '../db.js';
import { HttpError, conflict, notFound } from '../middleware/errors.js';
import * as V from '../middleware/validate.js';
import { recordAudit } from '../services/audit.js';
import { placeBooking } from '../services/booking-write.js';
import { BOOKING_SELECT, alertVars, barberAlertPhone, serializeBooking } from '../services/bookings.js';
import { assertBookableDate, getBookingMode, getSetting } from '../services/catalog.js';
import { aheadOfBooking } from '../services/queue.js';
import { fmtTime } from '../util/dates.js';

const TOKEN_RE = /^(?:[A-Za-z0-9_-]{16}|[0-9a-f]{64})$/; // 64 hex: links made before they were shortened
/** Upcoming bookings one phone number may hold online (enough for a family). The clerk can book more. */
export const MAX_OPEN_PER_PHONE = 5;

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

    const mode = await getBookingMode(pool);
    const status = mode === 'auto' ? 'confirmed' : 'requested';
    const row = await withTx(pool, async (db) => {
      const placed = await placeBooking(db, { barberId, serviceId, date, startMin, name, phone, now, status, customerToken: req.get('x-customer-token') ?? null, maxOpen: MAX_OPEN_PER_PHONE });
      await recordAudit(db, { id: null, name }, {
        action: 'booking_created', barberId: placed.barber_id, bookingId: placed.id,
        summary: `${name} booked ${placed.service_name} with ${placed.barber_name} on ${placed.date} at ${fmtTime(placed.start_min)} (${status === 'confirmed' ? 'confirmed at once' : 'waiting for the clerk'})`,
      });
      return placed;
    });

    // After commit: alerts and live events. Neither can fail the request.
    const ev = { booking_id: row.id, barber_id: row.barber_id, date: row.date, start_min: row.start_min };
    if (status === 'confirmed') {
      const to = await barberAlertPhone(pool, row.barber_id).catch(() => null);
      await alerts.notify('booking_confirmed', row.customer_phone, alertVars(row));
      await alerts.notify('booking_forwarded', to, alertVars(row));
      events.publish('booking_forwarded', ev, { barberId: row.barber_id });
    } else {
      // Only the clerk and admin hear about a request; the barber hears once the clerk confirms it.
      events.publish('booking_requested', ev, { barberId: null });
      const to = await getSetting(pool, 'alert_phone', null);
      if (to) await alerts.notify('booking_requested', to, { ...alertVars(row), path: '/staff/clerk' });
    }
    events.publish('queue_changed', { barber_id: row.barber_id, date: row.date }, { barberId: status === 'confirmed' ? row.barber_id : null });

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
    const { ahead, est_wait_min } = await aheadOfBooking(pool, { ...row, id: row.id }, row.avg_cut_min, now);
    res.json({
      booking: {
        ...serializeBooking(row),
        arrive_by_min: row.start_min - row.arrive_early_min,
        arrive_by: fmtTime(row.start_min - row.arrive_early_min),
        estimated_done_min: row.start_min + row.duration_min,
        estimated_done: fmtTime(row.start_min + row.duration_min),
        ahead,
        est_wait_min,
      },
    });
  });

  r.post('/bookings/:token/cancel', async (req, res) => {
    let was;
    const row = await withTx(pool, async (db) => {
      const cur = await byToken(db, req.params.token, { lock: true });
      if (!['requested', 'confirmed'].includes(cur.status)) {
        throw conflict('invalid_state', `A booking that is ${cur.status} cannot be cancelled`);
      }
      was = cur.status;
      await db.query("UPDATE bookings SET status='cancelled', updated_at=now() WHERE id=$1", [cur.id]);
      await recordAudit(db, { id: null, name: cur.customer_name }, {
        action: 'booking_cancelled_by_customer', barberId: cur.barber_id, bookingId: cur.id,
        summary: `${cur.customer_name} cancelled their ${fmtTime(cur.start_min)} booking with ${cur.barber_name} on ${cur.date}`,
      });
      return { ...cur, status: 'cancelled' };
    });
    // The barber only knows about confirmed bookings, so only then is he told.
    const barberId = was === 'confirmed' ? row.barber_id : null;
    if (barberId) {
      const to = await barberAlertPhone(pool, row.barber_id).catch(() => null);
      await alerts.notify('booking_cancelled', to, alertVars(row));
    }
    events.publish('booking_updated', { booking_id: row.id, barber_id: row.barber_id, status: 'cancelled' }, { barberId });
    events.publish('queue_changed', { barber_id: row.barber_id, date: row.date }, { barberId });
    res.json({ booking: serializeBooking(row) });
  });

  return r;
}
