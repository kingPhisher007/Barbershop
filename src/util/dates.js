// Date helpers. The shop runs on Africa/Accra (UTC+0, no DST), so UTC === local.
// Dates are 'YYYY-MM-DD' strings, times are minutes since local midnight.

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidDate(s) {
  if (typeof s !== 'string') return false;
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Today's local date string for a Date `now`. */
export function todayStr(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

/** Minutes since local midnight for a Date `now`. */
export function minutesOfDay(now = new Date()) {
  return now.getUTCHours() * 60 + now.getUTCMinutes();
}

/** 0=Sunday .. 6=Saturday */
export function weekdayOf(dateStr) {
  return new Date(`${dateStr}T00:00:00Z`).getUTCDay();
}

export function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 615 -> '10:15 AM' */
export function fmtTime(min) {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  const h24 = Math.floor(m / 60);
  const mm = String(m % 60).padStart(2, '0');
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${mm} ${suffix}`;
}

/** '2030-01-08' -> 'Tue 8 Jan' */
export function fmtDate(dateStr) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]} ${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]}`;
}

/** 4000 -> 'GH₵40.00' */
export function fmtPrice(pesewas) {
  return `GH₵${(pesewas / 100).toFixed(2)}`;
}

export function initials(name) {
  return String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
}
