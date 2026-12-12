/**
 * Normalise a Ghana phone number. Accepts `+233XXXXXXXXX` or `0XXXXXXXXX`
 * (spaces, dashes, dots and brackets ignored). Returns `+233XXXXXXXXX` or null.
 */
export function normalizePhone(input) {
  if (typeof input !== 'string') return null;
  const s = input.trim().replace(/[\s\-().]/g, '');
  let m = /^\+233([1-9]\d{8})$/.exec(s);
  if (m) return `+233${m[1]}`;
  m = /^0([1-9]\d{8})$/.exec(s);
  if (m) return `+233${m[1]}`;
  return null;
}
