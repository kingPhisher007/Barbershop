// Per-browser memory: the customer token that proves "these are my bookings". Storage can be blocked, so never assume it works.
// Several shops share one address, so each shop's entries carry its path.
import { BASE } from './dom.js';

const KEY = `barber.customerToken${BASE}`;
const BOOKINGS_KEY = `barber.bookings${BASE}`; // status-link tokens of bookings made on this device, newest first
const MAX_REMEMBERED = 20;

export function getCustomerToken() {
  try { return localStorage.getItem(KEY) || ''; } catch { return ''; }
}

export function setCustomerToken(token) {
  try { localStorage.setItem(KEY, token); } catch { /* private mode: bookings still work, just not "your usual" */ }
}

export function rememberedBookings() {
  try {
    const list = JSON.parse(localStorage.getItem(BOOKINGS_KEY) || '[]');
    return Array.isArray(list) ? list.filter((t) => typeof t === 'string') : [];
  } catch { return []; }
}

export function rememberBooking(manageToken) {
  try {
    localStorage.setItem(BOOKINGS_KEY, JSON.stringify([manageToken, ...rememberedBookings().filter((t) => t !== manageToken)].slice(0, MAX_REMEMBERED)));
  } catch { /* private mode */ }
}
