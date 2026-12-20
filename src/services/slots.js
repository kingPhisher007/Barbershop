// Pure slot engine. No I/O, no DB, no clock (pass `now`).
//
// Slot STEP = barber.avg_cut_min + buffer, so back-to-back slots can all be booked. A slot starting at `s` for a service of `durationMin`
// occupies [s, s + durationMin + buffer). It is available when that interval
//   - lies inside one working-hours window for that weekday,
//   - overlaps no blocking booking (each booking occupies [start, start + duration + buffer)),
//   - and, for today, starts at least CUTOFF_MIN minutes after `now`.
// Unavailable grid slots are still returned (available:false) so the UI can strike them through.
// Days with no hours for that weekday, or with time off, return [].

import { fmtTime, isValidDate, minutesOfDay, todayStr, weekdayOf } from '../util/dates.js';

export { fmtTime };
export const CUTOFF_MIN = 10;

/** Duration of a service for a barber. kind: avg | avg_plus | fixed. */
export function serviceDuration(service, barber) {
  switch (service.kind) {
    case 'avg':
      return barber.avg_cut_min;
    case 'avg_plus':
      return barber.avg_cut_min + service.minutes;
    case 'fixed':
      return service.minutes;
    default:
      throw new TypeError(`unknown service kind: ${service.kind}`);
  }
}

/** Minutes between slot starts. Without the buffer in it, every booking would also block the slot after it. */
export const slotStep = (barber) => barber.avg_cut_min + (barber.buffer_min ?? 5);

/**
 * @param {object} p
 * @param {{avg_cut_min:number, buffer_min?:number}} p.barber
 * @param {number} p.durationMin           service duration in minutes
 * @param {string} p.date                  'YYYY-MM-DD'
 * @param {Array<{weekday:number,start_min:number,end_min:number}>} p.hours  whole week; filtered by weekday here
 * @param {Array<string|{date:string}>} [p.timeOff]
 * @param {Array<{start_min:number,duration_min:number}>} [p.bookings]  blocking bookings / in-chair walk-ins
 * @param {Date} [p.now]
 * @returns {Array<{start_min:number,end_min:number,label:string,available:boolean}>}
 */
export function getSlots({ barber, durationMin, date, hours, timeOff = [], bookings = [], now = new Date() }) {
  if (!barber || !Number.isInteger(barber.avg_cut_min) || barber.avg_cut_min <= 0) {
    throw new TypeError('barber.avg_cut_min must be a positive integer');
  }
  if (!Number.isInteger(durationMin) || durationMin <= 0) throw new TypeError('durationMin must be a positive integer');
  if (!isValidDate(date)) throw new TypeError('date must be YYYY-MM-DD');

  if (timeOff.some((t) => (typeof t === 'string' ? t : t.date) === date)) return [];

  const buffer = barber.buffer_min ?? 5;
  const step = slotStep(barber);
  const weekday = weekdayOf(date);
  const windows = hours
    .filter((h) => h.weekday === weekday)
    .map((h) => ({ start: h.start_min, end: h.end_min }))
    .sort((a, b) => a.start - b.start);

  const today = todayStr(now);
  let earliest; // minimum allowed start minute
  if (date < today) earliest = Infinity;
  else if (date === today) earliest = minutesOfDay(now) + CUTOFF_MIN;
  else earliest = -Infinity;

  const busy = bookings.map((b) => ({ start: b.start_min, end: b.start_min + b.duration_min + buffer }));

  const slots = [];
  const seen = new Set();
  for (const w of windows) {
    for (let s = w.start; s + durationMin + buffer <= w.end; s += step) {
      if (seen.has(s)) continue;
      seen.add(s);
      const occEnd = s + durationMin + buffer;
      const clash = busy.some((b) => s < b.end && b.start < occEnd);
      slots.push({
        start_min: s,
        end_min: s + durationMin,
        label: fmtTime(s),
        available: !clash && s >= earliest,
      });
    }
  }
  return slots;
}

/** First available slot at or after `fromMin`, or null. */
export function nextFree(slots, fromMin = 0) {
  return slots.find((s) => s.available && s.start_min >= fromMin) ?? null;
}
