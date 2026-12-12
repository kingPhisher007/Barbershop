import { Router } from 'express';
import { unauthorized } from '../middleware/errors.js';
import { BOOKING_SELECT, serializeBooking } from '../services/bookings.js';

const TOKEN_RE = /^[0-9a-f]{64}$/;

async function customerFromHeader(pool, req) {
  const t = req.get('x-customer-token');
  if (!t || !TOKEN_RE.test(t)) return null;
  const r = await pool.query('SELECT id, name FROM customers WHERE token=$1', [t]);
  return r.rows[0] ?? null;
}

/**
 * GET /api/me/recommendation, GET /api/me/bookings (header X-Customer-Token).
 * Recommendation: 'last_visit' = barber of the most recent `done` booking;
 * else 'most_booked' = barber with most non-declined/cancelled/no_show bookings (ties: most recent);
 * else null. Inactive barbers and the walk-in chair are never recommended.
 */
export function createMeRouter(ctx) {
  const { pool } = ctx;
  const r = Router();

  r.get('/me/recommendation', async (req, res) => {
    const c = await customerFromHeader(pool, req);
    if (!c) return res.json({ barber_id: null, reason: null });
    const last = await pool.query(
      `SELECT b.barber_id FROM bookings b JOIN barbers bar ON bar.id = b.barber_id
        WHERE b.customer_id=$1 AND b.status='done' AND bar.active AND NOT bar.is_walkin_chair
        ORDER BY b.date DESC, b.start_min DESC, b.id DESC LIMIT 1`,
      [c.id],
    );
    if (last.rowCount) return res.json({ barber_id: last.rows[0].barber_id, reason: 'last_visit' });
    const most = await pool.query(
      `SELECT b.barber_id, count(*) AS n, max(b.date) AS last_date
         FROM bookings b JOIN barbers bar ON bar.id = b.barber_id
        WHERE b.customer_id=$1 AND b.status NOT IN ('declined','cancelled','no_show') AND bar.active AND NOT bar.is_walkin_chair
        GROUP BY b.barber_id ORDER BY n DESC, last_date DESC, b.barber_id LIMIT 1`,
      [c.id],
    );
    if (most.rowCount) return res.json({ barber_id: most.rows[0].barber_id, reason: 'most_booked' });
    res.json({ barber_id: null, reason: null });
  });

  r.get('/me/bookings', async (req, res) => {
    const c = await customerFromHeader(pool, req);
    if (!c) throw unauthorized('A valid X-Customer-Token header is required');
    const { rows } = await pool.query(
      `${BOOKING_SELECT} WHERE b.customer_id=$1 ORDER BY b.date DESC, b.start_min DESC, b.id DESC LIMIT 50`,
      [c.id],
    );
    res.json({ customer: { name: c.name }, bookings: rows.map((x) => serializeBooking(x, { includeToken: true })) });
  });

  return r;
}
