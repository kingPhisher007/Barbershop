import { ApiError } from '../api.js';
import { BASE } from '../dom.js';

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
    res = await fetch(BASE + url, { method, headers, body: payload, credentials: 'same-origin' });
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

  // barber (his own schedule, profile and photos)
  bookings: (date) => request('GET', `/api/barber/bookings?date=${date}`),
  profile: () => request('GET', '/api/barber/profile'),
  saveProfile: (body) => request('PUT', '/api/barber/profile', body),
  uploadPhoto: (formData) => request('POST', '/api/barber/portfolio', formData, { form: true }),
  removePhoto: (id) => request('DELETE', `/api/barber/portfolio/${id}`),

  // clerk: queue
  board: () => request('GET', '/api/clerk/board'),
  addWalkin: (body) => request('POST', '/api/clerk/walkins', body),
  next: (barberId, expected) => request('POST', `/api/clerk/barbers/${barberId}/next`, { expected_in_chair: expected }),
  bookingStatus: (id, status) => request('POST', `/api/clerk/bookings/${id}/status`, { status }),
  walkinStatus: (id, status) => request('POST', `/api/clerk/walkins/${id}/status`, { status }),

  // clerk: bookings
  incoming: () => request('GET', '/api/clerk/incoming'),
  dayBookings: (date) => request('GET', `/api/clerk/bookings?date=${date}`),
  createBooking: (body) => request('POST', '/api/clerk/bookings', body),
  confirmBooking: (id) => request('POST', `/api/clerk/bookings/${id}/confirm`, {}),
  rescheduleBooking: (id, body) => request('POST', `/api/clerk/bookings/${id}/reschedule`, body),
  declineBooking: (id, reason) => request('POST', `/api/clerk/bookings/${id}/decline`, { reason }),
  cancelBooking: (id, reason) => request('POST', `/api/clerk/bookings/${id}/cancel`, { reason }),

  // clerk: barber schedules and history
  clerkBarbers: () => request('GET', '/api/clerk/barbers'),
  saveBarberSettings: (id, body) => request('PUT', `/api/clerk/barbers/${id}/settings`, body),
  saveBarberHours: (id, hours) => request('PUT', `/api/clerk/barbers/${id}/hours`, { hours }),
  addBarberTimeOff: (id, date, reason) => request('POST', `/api/clerk/barbers/${id}/time-off`, { date, reason }),
  removeBarberTimeOff: (id, tid) => request('DELETE', `/api/clerk/barbers/${id}/time-off/${tid}`),
  history: () => request('GET', '/api/clerk/history?limit=200'),

  // admin
  adminStaff: () => request('GET', '/api/admin/staff'),
  addStaff: (body) => request('POST', '/api/admin/staff', body),
  saveStaff: (id, body) => request('PUT', `/api/admin/staff/${id}`, body),
  setStaffActive: (id, active) => request('PUT', `/api/admin/staff/${id}`, { active }),
  setWalkinChair: (barberId, enabled) => request('PUT', `/api/admin/barbers/${barberId}/walkin-chair`, { enabled }),
  services: () => request('GET', '/api/admin/services'),
  addService: (body) => request('POST', '/api/admin/services', body),
  saveService: (id, body) => request('PUT', `/api/admin/services/${id}`, body),
  backupStatus: () => request('GET', '/api/admin/backup/status'),
  restoreBackup: (file) => request('POST', '/api/admin/restore', file, { form: true }),
  setPermissions: (barberId, body) => request('PUT', `/api/admin/barbers/${barberId}/permissions`, body),
  settings: () => request('GET', '/api/admin/settings'),
  saveSettings: (body) => request('PUT', '/api/admin/settings', body),
};
