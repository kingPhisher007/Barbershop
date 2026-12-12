// Dates and times. The shop runs on Africa/Accra (UTC+0, no daylight saving), so UTC dates are shop dates.

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function fmtTime(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}

export const todayStr = () => new Date().toISOString().slice(0, 10);

export function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const weekdayOf = (dateStr) => new Date(`${dateStr}T00:00:00Z`).getUTCDay();
export const weekdayShort = (dateStr) => WEEKDAYS[weekdayOf(dateStr)];
export const dayNumber = (dateStr) => Number(dateStr.slice(8, 10));
export const longDate = (dateStr) => `${weekdayShort(dateStr)} ${dayNumber(dateStr)} ${MONTHS[Number(dateStr.slice(5, 7)) - 1]}`;

/** '10:15 AM' -> minutes since midnight, or null. */
export function parseTimeLabel(label) {
  const m = /^(\d{1,2}):(\d{2}) (AM|PM)$/.exec(label || '');
  if (!m) return null;
  return ((Number(m[1]) % 12) + (m[3] === 'PM' ? 12 : 0)) * 60 + Number(m[2]);
}

/**
 * Opening hours as display lines from barbers' working_hours rows ({weekday, start_min, end_min}).
 * The shop is open on a weekday from the earliest start to the latest end of any barber.
 * Returns e.g. [{days:'Mon to Sat', text:'9:00 AM to 6:00 PM'}, {days:'Sun', text:'Closed'}].
 */
export function hoursLines(rows) {
  const byDay = new Map();
  for (const r of rows) {
    const cur = byDay.get(r.weekday);
    byDay.set(r.weekday, cur ? { start: Math.min(cur.start, r.start_min), end: Math.max(cur.end, r.end_min) } : { start: r.start_min, end: r.end_min });
  }
  const order = [1, 2, 3, 4, 5, 6, 0];
  const lines = [];
  for (const wd of order) {
    const d = byDay.get(wd);
    const text = d ? `${fmtTime(d.start)} to ${fmtTime(d.end)}` : 'Closed';
    const last = lines[lines.length - 1];
    if (last && last.text === text) last.to = wd;
    else lines.push({ from: wd, to: wd, text });
  }
  return lines.map((l) => ({ days: l.from === l.to ? WEEKDAYS[l.from] : `${WEEKDAYS[l.from]} to ${WEEKDAYS[l.to]}`, text: l.text }));
}
