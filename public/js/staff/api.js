import { ApiError } from '../api.js';

// Staff requests always carry the CSRF header; a 401 anywhere sends the person back to the login screen.
let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };

async function request(method, url, body, { form = false, quiet401 = false } = {}) {
  const headers = { 'x-requested-with': 'barber-app' };
  let payload;
  if (body !== undefined) {
    if (form) payload = body;
    else { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  }
  let res;
  try {
    res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'network', 'Cannot reach the server. Check the connection and try again.');
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) {
    const e = data?.error;
    if (res.status === 401 && !quiet401) onUnauthorized();
    throw new ApiError(res.status, e?.code || 'error', e?.message || 'Something went wrong. Please try again.', e?.field);
  }
  return data;
}

export const staff = {
  me: () => request('GET', '/api/auth/me', undefined, { quiet401: true }),
  login: (login, password) => request('POST', '/api/auth/login', { login, password }, { quiet401: true }),
  logout: () => request('POST', '/api/auth/logout', {}, { quiet401: true }),
  changePassword: (current_password, new_password) => request('POST', '/api/auth/change-password', { current_password, new_password }),

  // barber
  bookings: (date) => request('GET', `/api/barber/bookings?date=${date}`),
  requests: () => request('GET', '/api/barber/requests'),
  confirm: (id) => request('POST', `/api/barber/bookings/${id}/confirm`, {}),
  decline: (id) => request('POST', `/api/barber/bookings/${id}/decline`, {}),
  profile: () => request('GET', '/api/barber/profile'),
  saveProfile: (body) => request('PUT', '/api/barber/profile', body),
  saveHours: (hours) => request('PUT', '/api/barber/hours', { hours }),
  addTimeOff: (date, reason) => request('POST', '/api/barber/time-off', { date, reason }),
  removeTimeOff: (id) => request('DELETE', `/api/barber/time-off/${id}`),
  uploadPhoto: (formData) => request('POST', '/api/barber/portfolio', formData, { form: true }),
  removePhoto: (id) => request('DELETE', `/api/barber/portfolio/${id}`),

  // clerk
  board: () => request('GET', '/api/clerk/board'),
  addWalkin: (body) => request('POST', '/api/clerk/walkins', body),
  next: (barberId, expected) => request('POST', `/api/clerk/barbers/${barberId}/next`, { expected_in_chair: expected }),
  bookingStatus: (id, status) => request('POST', `/api/clerk/bookings/${id}/status`, { status }),
  walkinStatus: (id, status) => request('POST', `/api/clerk/walkins/${id}/status`, { status }),
};
