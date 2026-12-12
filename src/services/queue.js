// Live queue per barber per day.
//
// Waiting list order = confirmed bookings (key: their start_min) merged with waiting walk-ins
// (key: minute of arrival), ascending; ties: bookings before walk-ins, then id.
// In-chair people (bookings with status in_chair, walk-ins with status in_chair) are listed separately.
//
// Entry: {kind:'booking'|'walkin', id, name, phone, key_min, start_min?, duration_min?, status}
import { fmtTime } from '../util/dates.js';

const ARRIVAL_MIN = `(EXTRACT(HOUR FROM w.created_at AT TIME ZONE 'UTC')*60 + EXTRACT(MINUTE FROM w.created_at AT TIME ZONE 'UTC'))::int`;

/** @param db pool or client */
export async function getQueue(db, barberId, date) {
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
    waiting: entries.filter((e) => e.status !== 'in_chair').sort(order),
  };
}

/**
 * How many people are ahead of a booking, and the estimated wait.
 * Applies to today's requested/confirmed bookings; otherwise returns {ahead:null, est_wait_min:null}.
 */
export async function aheadOfBooking(db, booking, barberAvgMin, today) {
  if (booking.date !== today || !['requested', 'confirmed'].includes(booking.status)) {
    return { ahead: null, est_wait_min: null };
  }
  const q = await getQueue(db, booking.barber_id, booking.date);
  const waitingBefore = q.waiting.filter(
    (e) => !(e.kind === 'booking' && e.id === booking.id) && e.key_min < booking.start_min,
  ).length;
  const ahead = q.in_chair.length + waitingBefore;
  return { ahead, est_wait_min: ahead * barberAvgMin };
}
