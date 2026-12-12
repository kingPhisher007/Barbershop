// Hand-rolled validation helpers. Each throws HttpError(400, 'validation_error', msg, {field}).
import { badRequest } from './errors.js';
import { isValidDate } from '../util/dates.js';
import { normalizePhone } from './phone.js';

/** Body must be a plain JSON object. */
export function bodyObject(req) {
  const b = req.body;
  if (b === null || typeof b !== 'object' || Array.isArray(b)) throw badRequest('Request body must be a JSON object');
  return b;
}

export function int(value, field, { min = -Infinity, max = Infinity, optional = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return undefined;
    throw badRequest(`${field} is required`, field);
  }
  const n = typeof value === 'string' && /^-?\d+$/.test(value.trim()) ? Number(value) : value;
  if (!Number.isInteger(n)) throw badRequest(`${field} must be an integer`, field);
  if (n < min || n > max) throw badRequest(`${field} must be between ${min} and ${max}`, field);
  return n;
}

/** Positive integer id (path params, body ids). */
export const id = (value, field = 'id') => int(value, field, { min: 1, max: 2147483647 });

export function str(value, field, { min = 1, max = 200, optional = false, allowEmpty = false } = {}) {
  if (value === undefined || value === null) {
    if (optional) return undefined;
    throw badRequest(`${field} is required`, field);
  }
  if (typeof value !== 'string') throw badRequest(`${field} must be a string`, field);
  const s = value.trim();
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(s.replace(/[\n\t]/g, ''))) throw badRequest(`${field} contains invalid characters`, field);
  if (s.length === 0 && allowEmpty) return s;
  if (s.length < min) throw badRequest(min <= 1 ? `${field} is required` : `${field} must be at least ${min} characters`, field);
  if (s.length > max) throw badRequest(`${field} must be at most ${max} characters`, field);
  return s;
}

export function date(value, field = 'date') {
  if (typeof value !== 'string' || !isValidDate(value)) throw badRequest(`${field} must be a valid date (YYYY-MM-DD)`, field);
  return value;
}

export function phone(value, field = 'phone') {
  const p = normalizePhone(value);
  if (!p) throw badRequest(`${field} must be a Ghana number like 0241234567 or +233241234567`, field);
  return p;
}

export function oneOf(value, field, allowed) {
  if (!allowed.includes(value)) throw badRequest(`${field} must be one of: ${allowed.join(', ')}`, field);
  return value;
}

export function bool(value, field, { optional = false } = {}) {
  if (value === undefined && optional) return undefined;
  if (typeof value !== 'boolean') throw badRequest(`${field} must be true or false`, field);
  return value;
}

/** Phone or empty/null. Returns the normalised phone, or null when blank/absent. `undefined` stays undefined. */
export function optionalPhone(value, field = 'phone') {
  if (value === undefined) return undefined;
  if (value === null || (typeof value === 'string' && value.trim() === '')) return null;
  return phone(value, field);
}

/** Raw password: not trimmed, 1..72 bytes (bcrypt ignores anything past 72). `min` enforces policy for NEW passwords. */
export function password(value, field = 'password', { min = 1 } = {}) {
  if (typeof value !== 'string') throw badRequest(`${field} is required`, field);
  if (value.length < min) throw badRequest(`${field} must be at least ${min} characters`, field);
  if (Buffer.byteLength(value, 'utf8') > 72) throw badRequest(`${field} must be at most 72 bytes`, field);
  return value;
}

/** Reject keys that are not in `allowed` (400 naming the first offender). */
export function onlyKeys(obj, allowed) {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) throw badRequest(`Unknown field: ${k}`, k);
  }
}
