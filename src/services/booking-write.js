// Writes that create or move a booking. Callers run these inside a transaction (`db` is the client) and send alerts and
// live events themselves after the commit.
import { randomBytes } from 'node:crypto';
import { conflict, notFound } from '../middleware/errors.js';
import { minutesOfDay, todayStr } from '../util/dates.js';
import { slotsFor } from './availability.js';
import { BOOKING_SELECT } from './bookings.js';
import { loadBarber, loadService, walkinChairError } from './catalog.js';
import { serviceDuration } from './slots.js';

const slotUnavailable = () => conflict('slot_unavailable', 'That time is no longer available, please pick another slot');

/**
 * Create a booking (and the customer, by phone). Locks the barber row, re-checks the slot. Returns the BOOKING_SELECT row plus customer_token.
 * `customer_token` opens all of a customer's bookings, so it is null when the phone was already known and the caller did not
 * present that customer's token: knowing someone's number must not be enough to read or cancel their bookings.
 * `maxOpen`: refuse when this phone would hold more than that many upcoming bookings.
 */
export async function placeBooking(db, { barberId, serviceId, date, startMin, name, phone, now, status, customerToken = null, maxOpen = null }) {
  const barber = await loadBarber(db, barberId, { lock: true });
  if (barber.is_walkin_chair) throw walkinChairError();
  const service = await loadService(db, serviceId);
  const duration = serviceDuration(service, barber);
  const slots = await slotsFor(db, barber, duration, date, now);
  const slot = slots.find((s) => s.start_min === startMin);
  if (!slot || !slot.available) throw slotUnavailable();

  const newToken = randomBytes(32).toString('hex');
  const cust = await db.query(
    `INSERT INTO customers (name, phone, token) VALUES ($1,$2,$3)
     ON CONFLICT (phone) DO UPDATE SET name = EXCLUDED.name RETURNING id, token`,
    [name, phone, newToken],
  );
  if (maxOpen !== null) {
    // The upsert above holds the customer row, so two requests at once cannot both slip under the limit.
    const open = await db.query(
      "SELECT count(*) AS n FROM bookings WHERE customer_id=$1 AND status IN ('requested','confirmed') AND (date > $2 OR (date = $2 AND start_min >= $3))",
      [cust.rows[0].id, todayStr(now), minutesOfDay(now)],
    );
    if (open.rows[0].n >= maxOpen) {
      throw conflict('too_many_bookings', `This number already has ${maxOpen} upcoming bookings. Cancel one first, or call the shop.`);
    }
  }
  const ins = await db.query(
    `INSERT INTO bookings (customer_id, barber_id, service_id, date, start_min, duration_min, price_pesewas, status, manage_token)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [cust.rows[0].id, barber.id, service.id, date, startMin, duration, service.price_pesewas, status, randomBytes(12).toString('base64url')],
  );
  const full = await db.query(`${BOOKING_SELECT} WHERE b.id=$1`, [ins.rows[0].id]);
  return { ...full.rows[0], customer_token: [newToken, customerToken].includes(cust.rows[0].token) ? cust.rows[0].token : null };
}

/**
 * Move a requested or confirmed booking to another time and/or barber. Keeps status and price; the duration is
 * recomputed for the target barber. Returns {before, after} (BOOKING_SELECT rows).
 */
export async function moveBooking(db, bookingId, { barberId, date, startMin, now }) {
  const first = await db.query('SELECT barber_id FROM bookings WHERE id=$1', [bookingId]);
  if (!first.rowCount) throw notFound('Booking not found');
  const targetId = barberId ?? first.rows[0].barber_id;
  // Lock every barber row involved in ascending id order (the same order everywhere), then the booking.
  const ids = [...new Set([first.rows[0].barber_id, targetId])].sort((a, b) => a - b);
  await db.query('SELECT id FROM barbers WHERE id = ANY($1) ORDER BY id FOR UPDATE', [ids]);
  const target = await loadBarber(db, targetId);
  if (target.is_walkin_chair) throw walkinChairError();

  const q = await db.query(`${BOOKING_SELECT} WHERE b.id=$1 FOR UPDATE OF b`, [bookingId]);
  const before = q.rows[0];
  if (!before || before.barber_id !== first.rows[0].barber_id) throw conflict('invalid_state', 'The booking changed while you were editing it; refresh and try again');
  if (!['requested', 'confirmed'].includes(before.status)) {
    throw conflict('invalid_state', `A booking that is ${before.status} cannot be moved`);
  }
  const svc = await db.query('SELECT * FROM services WHERE id=$1', [before.service_id]); // may be inactive by now
  const newDate = date ?? before.date;
  const duration = serviceDuration(svc.rows[0], target);
  const slots = await slotsFor(db, target, duration, newDate, now, { excludeBookingId: bookingId });
  const slot = slots.find((s) => s.start_min === startMin);
  if (!slot || !slot.available) throw slotUnavailable();

  await db.query(
    'UPDATE bookings SET barber_id=$2, date=$3, start_min=$4, duration_min=$5, updated_at=now() WHERE id=$1',
    [bookingId, target.id, newDate, startMin, duration],
  );
  const after = await db.query(`${BOOKING_SELECT} WHERE b.id=$1`, [bookingId]);
  return { before, after: after.rows[0] };
}
