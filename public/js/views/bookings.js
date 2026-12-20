import { api, ApiError } from '../api.js';
import { fill, h, icon } from '../dom.js';
import { longDate } from '../format.js';
import { rememberedBookings } from '../store.js';

const LABEL = { requested: 'Waiting', confirmed: 'Confirmed', in_chair: 'In the chair', done: 'Done', declined: 'Declined', cancelled: 'Cancelled', no_show: 'Missed' };
const TONE = { confirmed: 'chip-solid', in_chair: 'chip-solid', done: 'chip-done', declined: 'chip-bad', cancelled: 'chip-bad', no_show: 'chip-bad' };

export async function bookingsView(root, { setTitle }) {
  setTitle('My bookings');
  let bookings = [];
  try {
    bookings = (await api.myBookings()).bookings;
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 401)) throw e; // no customer token on this device: show the empty state
  }

  // Bookings made here under a number the shop already knew are not in the list above; open them by their own links.
  const listed = new Set(bookings.map((b) => b.manage_token));
  const extra = await Promise.all(rememberedBookings().filter((t) => !listed.has(t))
    .map((t) => api.booking(t).then((r) => ({ ...r.booking, manage_token: t })).catch(() => null)));
  bookings = [...bookings, ...extra.filter(Boolean)].sort((a, b) => b.date.localeCompare(a.date) || b.start_min - a.start_min);

  const body = bookings.length
    ? h('div', { class: 'booking-list' }, bookings.map((b) => h('a', { class: 'booking-row', href: `/b/${b.manage_token}` },
      h('div', null,
        h('div', { class: 'when' }, `${longDate(b.date)} at ${b.start_label}`),
        h('div', { class: 'what' }, `${b.service.name} with ${b.barber.display_name}`)),
      h('span', { class: `chip ${TONE[b.status] || ''}` }, LABEL[b.status] || b.status))))
    : h('div', { class: 'status-card' },
      h('h1', null, 'No bookings on this device yet'),
      h('p', { class: 'muted' }, 'Bookings you make from this phone or browser show up here. If you booked somewhere else, open the link to that booking.'),
      h('div', { class: 'actions' }, h('a', { class: 'btn', href: '/book' }, 'Book a cut')));

  fill(root, h('div', { class: 'wrap page' },
    h('a', { class: 'crumb', href: '/' }, icon('back', 16), 'Back to the shop'),
    h('div', { class: 'page-title' }, h('h1', null, 'My ', h('span', null, 'bookings'))),
    body));
}
