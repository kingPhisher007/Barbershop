// Per-browser memory: the customer token that proves "these are my bookings". Storage can be blocked, so never assume it works.
const KEY = 'barber.customerToken';

export function getCustomerToken() {
  try { return localStorage.getItem(KEY) || ''; } catch { return ''; }
}

export function setCustomerToken(token) {
  try { localStorage.setItem(KEY, token); } catch { /* private mode: bookings still work, just not "your usual" */ }
}
