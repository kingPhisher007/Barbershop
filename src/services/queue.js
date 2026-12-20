// Live queue per barber per day.
//
// Waiting list order = who should be called next. Booked customers keep their time: a walk-in goes first only when their cut
// would be over by the next booking's start. See orderWaiting.
// In-chair people (bookings with status in_chair, walk-ins with status in_chair) are listed separately.
//
// Entry: {kind:'booking'|'walkin', id, name, phone, key_min, start_min?, duration_min?, status}
import { fmtTime, minutesOfDay, todayStr } from '../util/dates.js';

const ARRIVAL_MIN = `(EXTRACT(HOUR FROM w.created_at AT TIME ZONE 'UTC')*60 + EXTRACT(MINUTE FROM w.created_at AT TIME ZONE 'UTC'))::int`;

/** A booked customer may be called to the chair this many minutes before their time, not earlier. */
export const CALL_EARLY_MIN = 30;

/** Walk-ins are in the shop, so always callable; a booking only once `atMin` is close to its time. */
export const isDue = (entry, atMin) => entry.kind === 'walkin' || entry.start_min <= atMin + CALL_EARLY_MIN;

/**
 * Put waiting people in calling order, starting the chair at `fromMin`. Bookings go by booked time, walk-ins by arrival, and a
 * walk-in (about `avgMin` long) is slotted in only where it does not push a booking past its time.
 */
export function orderWaiting(entries, fromMin, avgMin) {
  const by = (a, b) => a.key_min - b.key_min || a.id - b.id;
  const bookings = entries.filter((e) => e.kind === 'booking').sort(by);
  const walkins = entries.filter((e) => e.kind === 'walkin').sort(by);
  const out = [];
  let t = fromMin;
  while (bookings.length || walkins.length) {
    if (bookings.length && (!walkins.length || bookings[0].start_min < t + avgMin)) {
      const b = bookings.shift();
      t = Math.max(t, b.start_min) + b.duration_min;
      out.push(b);
    } else {
      out.push(walkins.shift());
      t += avgMin;
    }
  }
  return out;
}

/** @param db pool or client. `now` sets where the calling order starts on that day. */
export async function getQueue(db, barberId, date, now) {
  const fromMin = date === todayStr(now) ? minutesOfDay(now) : 0;
  const avgMin = (await db.query('SELECT avg_cut_min FROM barbers WHERE id=$1', [barberId])).rows[0]?.avg_cut_min ?? 30;
  const [bk, wk] = await Promise.all([
    db.query(
      `SELECT b.id, b.status, b.start_min, b.duration_min, b.manage_token, c.name, c.phone
         FROM bookings b JOIN customers c ON c.id = b.customer_id
        WHERE b.barber_id=$1 AND b.date=$2 AND b.status IN ('confirmed','in_chair')`,
      [barberId, date],
    ),
    db.query(
      `SELECT w.id, w.status, w.name, w.phone, ${ARRIVAL_MIN} AS arrival_min
         FROM walkins w WHERE w.barber_id=$1 AND w.date=$2 AND w.status IN ('waiting','in_chair')`,
      [barberId, date],
    ),
  ]);
  const entries = [
    ...bk.rows.map((r) => ({
      kind: 'booking', id: r.id, name: r.name, phone: r.phone, status: r.status,
      key_min: r.start_min, start_min: r.start_min, start_label: fmtTime(r.start_min), duration_min: r.duration_min,
    })),
    ...wk.rows.map((r) => ({
      kind: 'walkin', id: r.id, name: r.name, phone: r.phone, status: r.status,
      key_min: r.arrival_min, arrival_label: fmtTime(r.arrival_min),
    })),
  ];
  const order = (a, b) => a.key_min - b.key_min || (a.kind === b.kind ? 0 : a.kind === 'booking' ? -1 : 1) || a.id - b.id;
  return {
    in_chair: entries.filter((e) => e.status === 'in_chair').sort(order),
    waiting: orderWaiting(entries.filter((e) => e.status !== 'in_chair'), fromMin, avgMin),
  };
}

/**
 * How many people are ahead of a booking, and the estimated wait.
 * The wait is never shorter than the time left until the booked start.
 * Applies to today's requested/confirmed bookings; otherwise returns {ahead:null, est_wait_min:null}.
 */
export async function aheadOfBooking(db, booking, barberAvgMin, now) {
  if (booking.date !== todayStr(now) || !['requested', 'confirmed'].includes(booking.status)) {
    return { ahead: null, est_wait_min: null };
  }
  const q = await getQueue(db, booking.barber_id, booking.date, now);
  const place = q.waiting.findIndex((e) => e.kind === 'booking' && e.id === booking.id);
  const waitingBefore = place >= 0 ? place : q.waiting.filter((e) => e.key_min < booking.start_min).length; // a request is not in line yet
  const ahead = q.in_chair.length + waitingBefore;
  return { ahead, est_wait_min: Math.max(ahead * barberAvgMin, booking.start_min - minutesOfDay(now)) };
}
