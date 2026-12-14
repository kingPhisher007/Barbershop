// Changes to a barber's schedule: hours, time off, cut time and buffer. Used by the clerk routes and, when the owner has
// given a barber the permission, by his own routes. `db` is a transaction client (these write several rows); callers also
// record the history line in the same transaction.
import { badRequest, notFound } from '../middleware/errors.js';
import * as V from '../middleware/validate.js';
import { fmtTime, todayStr } from '../util/dates.js';

const MAX_HOURS_ROWS = 28;

/** Validate and normalise a whole week. Returns rows sorted by weekday/start. */
export function parseHours(input) {
  if (!Array.isArray(input)) throw badRequest('hours must be an array', 'hours');
  if (input.length > MAX_HOURS_ROWS) throw badRequest(`hours may have at most ${MAX_HOURS_ROWS} ranges`, 'hours');
  const rows = input.map((h, i) => {
    if (h === null || typeof h !== 'object' || Array.isArray(h)) throw badRequest(`hours[${i}] must be an object`, 'hours');
    const weekday = V.int(h.weekday, `hours[${i}].weekday`, { min: 0, max: 6 });
    const start_min = V.int(h.start_min, `hours[${i}].start_min`, { min: 0, max: 1439 });
    const end_min = V.int(h.end_min, `hours[${i}].end_min`, { min: 1, max: 1440 });
    if (start_min >= end_min) throw badRequest(`hours[${i}]: start_min must be before end_min`, 'hours');
    return { weekday, start_min, end_min };
  });
  rows.sort((a, b) => a.weekday - b.weekday || a.start_min - b.start_min);
  for (let i = 1; i < rows.length; i++) {
    const p = rows[i - 1];
    const c = rows[i];
    if (p.weekday === c.weekday && c.start_min < p.end_min) {
      throw badRequest(`Overlapping hours on weekday ${c.weekday}: ${fmtTime(p.start_min)}-${fmtTime(p.end_min)} and ${fmtTime(c.start_min)}-${fmtTime(c.end_min)}`, 'hours');
    }
  }
  return rows;
}

export const hoursView = (h) => ({
  weekday: h.weekday, start_min: h.start_min, end_min: h.end_min,
  start_label: fmtTime(h.start_min), end_label: fmtTime(h.end_min),
});

/** Replace the whole week. Takes the same barber-row lock a booking takes, so a booking cannot slip in between delete and insert. */
export async function replaceHours(db, barberId, rows) {
  await db.query('SELECT id FROM barbers WHERE id=$1 FOR UPDATE', [barberId]);
  await db.query('DELETE FROM working_hours WHERE barber_id=$1', [barberId]);
  for (const h of rows) {
    await db.query('INSERT INTO working_hours (barber_id, weekday, start_min, end_min) VALUES ($1,$2,$3,$4)', [barberId, h.weekday, h.start_min, h.end_min]);
  }
  return rows;
}

/** Close one day. Existing bookings that day are left for the clerk to move; the count is returned as a warning. */
export async function addTimeOff(db, barberId, { date, reason }, now) {
  if (date < todayStr(now)) throw badRequest('date is in the past', 'date');
  const ins = await db.query(
    `INSERT INTO time_off (barber_id, date, reason) VALUES ($1,$2,$3)
     ON CONFLICT (barber_id, date) DO UPDATE SET reason = EXCLUDED.reason RETURNING id, date, reason`,
    [barberId, date, reason],
  );
  const open = await db.query(
    "SELECT count(*) AS n FROM bookings WHERE barber_id=$1 AND date=$2 AND status IN ('requested','confirmed')",
    [barberId, date],
  );
  return { time_off: ins.rows[0], open_bookings_that_day: open.rows[0].n };
}

/** Returns the removed row's date; 404 when the entry is not this barber's. */
export async function removeTimeOff(db, barberId, id) {
  const d = await db.query('DELETE FROM time_off WHERE id=$1 AND barber_id=$2 RETURNING date', [id, barberId]);
  if (!d.rowCount) throw notFound('Time off not found');
  return d.rows[0].date;
}

/** Validate {avg_cut_min?, buffer_min?}; throws 400 when empty or out of range. */
export function parseCutSettings(b) {
  const out = {};
  if (b.avg_cut_min !== undefined) out.avg_cut_min = V.int(b.avg_cut_min, 'avg_cut_min', { min: 10, max: 120 });
  if (b.buffer_min !== undefined) out.buffer_min = V.int(b.buffer_min, 'buffer_min', { min: 0, max: 30 });
  if (!Object.keys(out).length) throw badRequest('Provide avg_cut_min or buffer_min');
  return out;
}

export async function updateCutSettings(db, barberId, settings) {
  const keys = Object.keys(settings); // fixed whitelist from parseCutSettings, never user-supplied names
  const assignments = keys.map((k, i) => `${k}=$${i + 2}`).join(', ');
  await db.query(`UPDATE barbers SET ${assignments} WHERE id=$1`, [barberId, ...keys.map((k) => settings[k])]);
}
