// Booking queries + serialisation shared by public and staff routes.
import { fmtDate, fmtPrice, fmtTime, initials } from '../util/dates.js';

export const BOOKING_SELECT = `
  SELECT b.id, b.status, b.date, b.start_min, b.duration_min, b.price_pesewas, b.manage_token, b.created_at,
         b.barber_id, b.service_id, b.customer_id,
         bar.display_name AS barber_name, bar.avg_cut_min, bar.buffer_min, s.name AS service_name,
         c.name AS customer_name, c.phone AS customer_phone,
         COALESCE((SELECT (value #>> '{}')::int FROM settings WHERE key='arrive_early_min'), 5) AS arrive_early_min,
         (SELECT value #>> '{}' FROM settings WHERE key='shop_name') AS shop_name
    FROM bookings b
    JOIN barbers bar ON bar.id = b.barber_id
    JOIN services s ON s.id = b.service_id
    JOIN customers c ON c.id = b.customer_id`;

/** Customer-facing view of a booking row from BOOKING_SELECT (no phone). */
export function serializeBooking(r, { includeToken = false } = {}) {
  const out = {
    id: r.id,
    status: r.status,
    date: r.date,
    start_min: r.start_min,
    start_label: fmtTime(r.start_min),
    end_min: r.start_min + r.duration_min,
    end_label: fmtTime(r.start_min + r.duration_min),
    duration_min: r.duration_min,
    price_pesewas: r.price_pesewas,
    price_label: fmtPrice(r.price_pesewas),
    barber: { id: r.barber_id, display_name: r.barber_name, initials: initials(r.barber_name) },
    service: { id: r.service_id, name: r.service_name },
    customer: { name: r.customer_name },
    created_at: r.created_at,
  };
  if (includeToken) out.manage_token = r.manage_token;
  return out;
}

/** Phone to alert for a barber: his staff phone, else his public phone, else null. */
export async function barberAlertPhone(db, barberId) {
  const r = await db.query(
    'SELECT COALESCE(s.phone, b.public_phone) AS phone FROM barbers b JOIN staff s ON s.id = b.staff_id WHERE b.id=$1',
    [barberId],
  );
  return r.rows[0]?.phone ?? null;
}

/** Payload for alert templates. */
export function alertVars(r, extra = {}) {
  return {
    name: r.customer_name,
    customer: r.customer_name,
    barber: r.barber_name,
    service: r.service_name,
    when: `${fmtDate(r.date)} at ${fmtTime(r.start_min)}`,
    shop: r.shop_name,
    path: `/b/${r.manage_token}`,
    arrive_by: fmtTime(r.start_min - r.arrive_early_min),
    ...extra,
  };
}
