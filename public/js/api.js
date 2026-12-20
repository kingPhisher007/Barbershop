import { BASE } from './dom.js';
import { getCustomerToken } from './store.js';

export class ApiError extends Error {
  constructor(status, code, message, field) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

async function request(method, url, body) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  const token = getCustomerToken();
  if (token) headers['x-customer-token'] = token;
  let res;
  try {
    res = await fetch(BASE + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, 'network', 'Cannot reach the shop right now. Check your connection and try again.');
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty or non-JSON body */ }
  if (!res.ok) {
    const e = data?.error;
    throw new ApiError(res.status, e?.code || 'error', e?.message || 'Something went wrong. Please try again.', e?.field);
  }
  return data;
}

const memo = new Map();
const once = (key, fn) => {
  if (!memo.has(key)) memo.set(key, fn().catch((e) => { memo.delete(key); throw e; }));
  return memo.get(key);
};

export const api = {
  shop: () => once('shop', () => request('GET', '/api/shop')),
  barbers: () => request('GET', '/api/barbers'),
  barber: (id) => request('GET', `/api/barbers/${id}`),
  services: (barberId) => request('GET', `/api/services${barberId ? `?barber_id=${barberId}` : ''}`),
  slots: (barberId, date, serviceId) => request('GET', `/api/barbers/${barberId}/slots?date=${date}&service_id=${serviceId}`),
  book: (body) => request('POST', '/api/bookings', body),
  booking: (token) => request('GET', `/api/bookings/${encodeURIComponent(token)}`),
  cancel: (token) => request('POST', `/api/bookings/${encodeURIComponent(token)}/cancel`),
  recommendation: () => request('GET', '/api/me/recommendation'),
  myBookings: () => request('GET', '/api/me/bookings'),
};
