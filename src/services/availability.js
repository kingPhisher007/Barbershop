// DB-backed helpers around the pure slot engine.
import { getSlots, serviceDuration } from './slots.js';
import { todayStr } from '../util/dates.js';

export const BLOCKING_STATUSES = ['requested', 'confirmed', 'in_chair'];

export function priceAndDuration(service, barber) {
  return { duration_min: serviceDuration(service, barber), price_pesewas: service.price_pesewas };
}

/**
 * Load everything the slot engine needs for one barber/date and compute slots.
 * `db` is a pool or a client (use the client inside a transaction).
 * `excludeBookingId`: ignore that booking when looking for clashes (moving a booking must not clash with itself).
 */
export async function slotsFor(db, barber, durationMin, date, now = new Date(), { excludeBookingId = null } = {}) {
  const [hours, timeOff, bookings, walkins] = await Promise.all([
    db.query('SELECT weekday, start_min, end_min FROM working_hours WHERE barber_id=$1', [barber.id]),
    db.query('SELECT date FROM time_off WHERE barber_id=$1 AND date=$2', [barber.id, date]),
    db.query(
      // Once in the chair, a booking runs from when the customer sat down (updated_at), not from the booked time.
      `SELECT CASE WHEN status='in_chair' AND (updated_at AT TIME ZONE 'UTC')::date = date
                   THEN (EXTRACT(HOUR FROM updated_at AT TIME ZONE 'UTC')*60 + EXTRACT(MINUTE FROM updated_at AT TIME ZONE 'UTC'))::int
                   ELSE start_min END AS start_min, duration_min
         FROM bookings WHERE barber_id=$1 AND date=$2 AND status = ANY($3) AND ($4::int IS NULL OR id <> $4)`,
      [barber.id, date, BLOCKING_STATUSES, excludeBookingId],
    ),
    // A walk-in currently in the chair occupies [called_at, called_at + avg cut).
    date === todayStr(now)
      ? db.query(
          `SELECT (EXTRACT(HOUR FROM called_at AT TIME ZONE 'UTC')*60 + EXTRACT(MINUTE FROM called_at AT TIME ZONE 'UTC'))::int AS start_min
             FROM walkins WHERE barber_id=$1 AND date=$2 AND status='in_chair' AND called_at IS NOT NULL`,
          [barber.id, date],
        )
      : { rows: [] },
  ]);
  const blocking = [
    ...bookings.rows,
    ...walkins.rows.map((w) => ({ start_min: w.start_min, duration_min: barber.avg_cut_min })),
  ];
  return getSlots({
    barber,
    durationMin,
    date,
    hours: hours.rows,
    timeOff: timeOff.rows,
    bookings: blocking,
    now,
  });
}
