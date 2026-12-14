// Small shared lookups for routes.
import { HttpError, badRequest, notFound } from '../middleware/errors.js';
import { addDays, todayStr } from '../util/dates.js';

export async function getSetting(db, key, fallback = null) {
  const r = await db.query('SELECT value FROM settings WHERE key=$1', [key]);
  return r.rowCount ? r.rows[0].value : fallback;
}

/** 'clerk' (requests wait for the clerk, default) or 'auto' (confirmed at once). */
export async function getBookingMode(db) {
  return (await getSetting(db, 'booking_mode', 'clerk')) === 'auto' ? 'auto' : 'clerk';
}

export async function getAllSettings(db) {
  const r = await db.query('SELECT key, value FROM settings');
  return Object.fromEntries(r.rows.map((x) => [x.key, x.value]));
}

/** Active barber row or 404. `lock` adds FOR UPDATE (use inside a transaction). */
export async function loadBarber(db, barberId, { lock = false } = {}) {
  const r = await db.query(`SELECT * FROM barbers WHERE id=$1 AND active ${lock ? 'FOR UPDATE' : ''}`, [barberId]);
  if (!r.rowCount) throw notFound('Barber not found');
  return r.rows[0];
}

export async function loadService(db, serviceId) {
  const r = await db.query('SELECT * FROM services WHERE id=$1 AND active', [serviceId]);
  if (!r.rowCount) throw notFound('Service not found');
  return r.rows[0];
}

export function walkinChairError() {
  return new HttpError(409, 'walkin_chair_not_bookable', 'This chair is for walk-ins only and cannot be booked online');
}

/** 400 unless date is today..today+booking_window_days. */
export async function assertBookableDate(db, date, now) {
  const today = todayStr(now);
  if (date < today) throw badRequest('date is in the past', 'date');
  const windowDays = Number(await getSetting(db, 'booking_window_days', 30)) || 30;
  if (date > addDays(today, windowDays)) throw badRequest(`date must be within ${windowDays} days from today`, 'date');
}
