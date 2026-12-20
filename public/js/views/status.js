import { api, ApiError } from '../api.js';
import { fill, h, icon } from '../dom.js';
import { longDate } from '../format.js';

const POLL_MS = 15000;
const LIVE = new Set(['requested', 'confirmed', 'in_chair']);

// headline + chip look per status
function copy(b, messages) {
  const first = b.barber.display_name.split(' ')[0];
  switch (b.status) {
    case 'requested': return { chip: 'Waiting', tone: '', title: 'Waiting for the shop to confirm', text: messages ? 'You will get a text as soon as it is confirmed. You do not need to keep this page open.' : 'This page updates when the shop answers. Keep the link, or find it again under My bookings.' };
    case 'confirmed': return { chip: 'Confirmed', tone: 'chip-solid', title: `Confirmed. Arrive by ${b.arrive_by}`, text: messages ? 'We will text you again when it is nearly your turn.' : 'This page shows how many people are ahead of you on the day.' };
    case 'in_chair': return { chip: 'In the chair', tone: 'chip-solid', title: 'You\'re in the chair', text: `${first} is cutting your hair now.` };
    case 'done': return { chip: 'Done', tone: 'chip-done', title: 'All done', text: 'Pay your barber at the shop. See you next time.' };
    case 'declined': return { chip: 'Declined', tone: 'chip-bad', title: `${first} cannot take this time`, text: 'Pick another time and send a new request.' };
    case 'cancelled': return { chip: 'Cancelled', tone: 'chip-bad', title: 'Booking cancelled', text: 'Your time has been released.' };
    case 'no_show': return { chip: 'Missed', tone: 'chip-bad', title: 'Marked as missed', text: 'You did not arrive for this time. You can book again any time.' };
    default: return { chip: b.status, tone: '', title: 'Your booking', text: '' };
  }
}

const waitText = (min) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`);

function timeline(b) {
  const stopped = ['declined', 'cancelled', 'no_show'].includes(b.status);
  const rank = { requested: 0, confirmed: 1, in_chair: 2, done: 3 }[b.status];
  const steps = [
    ['Request sent', 'The shop has your request'],
    ['Shop confirms', 'Your time is held'],
    ['In the chair', 'Your cut starts'],
    ['Cut done', 'Pay at the shop'],
  ];
  return h('div', { class: 'timeline' }, steps.map(([label, sub], i) => h('div', { class: `tl${!stopped && i <= rank ? ' done' : ''}${stopped && i === 1 ? ' stopped' : ''}` },
    h('div', { class: 'tl-rail' }, h('div', { class: 'tl-dot' }), h('div', { class: 'tl-line' })),
    h('div', { class: 'tl-text' }, h('b', null, label), h('span', null, stopped && i === 1 ? copy(b).chip : sub)))));
}

export async function statusView(root, { params, setTitle, shop }) {
  const token = params[0];
  let booking;
  try {
    booking = (await api.booking(token)).booking;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      setTitle('Booking not found');
      fill(root, h('div', { class: 'wrap fatal' }, h('h1', null, 'Booking not found'), h('p', null, 'This link is not right, or the booking is no longer there. Check the link and try again.'), h('a', { class: 'btn', href: '/book' }, 'Book a cut')));
      return;
    }
    throw e;
  }
  setTitle('Your booking');

  const card = h('div', { class: 'status-card', 'aria-live': 'polite' });
  let confirming = false;
  let cancelError = '';
  let cancelling = false;

  async function cancel() {
    cancelling = true;
    cancelError = '';
    draw();
    try {
      booking = (await api.cancel(token)).booking;
      booking = (await api.booking(token)).booking; // refetch for the full view
      confirming = false;
    } catch (e) {
      cancelError = e.code === 'invalid_state' ? 'This booking can no longer be cancelled.' : e.message;
      confirming = false;
    }
    cancelling = false;
    draw();
  }

  function draw() {
    const b = booking;
    const c = copy(b, shop.messages);
    const canCancel = b.status === 'requested' || b.status === 'confirmed';
    const queue = b.status === 'confirmed' && typeof b.ahead === 'number'
      ? h('div', { class: 'queue-box' },
        h('div', null, h('small', null, 'People ahead of you'), h('b', null, String(b.ahead))),
        h('div', null, h('small', null, 'Estimated wait'), h('b', null, b.est_wait_min ? waitText(b.est_wait_min) : 'None')))
      : null;
    fill(card,
      h('span', { class: `chip ${c.tone}` }, c.chip),
      h('h1', null, c.title),
      c.text && h('p', { class: 'muted' }, c.text),
      queue,
      h('div', { class: 'rows' },
        row('Barber', b.barber.display_name),
        row('Service', b.service.name),
        row('Date', longDate(b.date)),
        row('Time', b.start_label),
        row('Cut takes about', `${b.duration_min} min`),
        row('Price', `${b.price_label}, pay after your cut`)),
      timeline(b),
      cancelError && h('div', { class: 'form-error', role: 'alert' }, cancelError),
      confirming
        ? h('div', { class: 'confirm-cancel' },
          h('div', null, 'Cancel this booking? Your time will be released.'),
          h('div', { class: 'actions' },
            h('button', { class: 'btn', type: 'button', disabled: cancelling, onClick: cancel }, cancelling ? 'Cancelling' : 'Yes, cancel booking'),
            h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => { confirming = false; draw(); } }, 'Keep booking')))
        : h('div', { class: 'actions' },
          canCancel && h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => { confirming = true; draw(); } }, 'Cancel booking'),
          !LIVE.has(b.status) && h('a', { class: 'btn', href: `/book?barber=${b.barber.id}` }, `Book ${b.barber.display_name.split(' ')[0]} again`),
          h('a', { class: 'btn btn-ghost', href: '/bookings' }, 'My bookings')));
  }

  const row = (k, v) => h('div', { class: 'row' }, h('span', null, k), h('span', null, v));

  fill(root, h('div', { class: 'wrap page' },
    h('a', { class: 'crumb', href: '/' }, icon('back', 16), 'Back to the shop'),
    h('div', { class: 'page-title' }, h('h1', null, 'Your ', h('span', null, 'booking'))),
    card));
  draw();

  // Keep it fresh while it matters: the barber may confirm, or your turn may come.
  const timer = setInterval(async () => {
    if (document.hidden || confirming || cancelling || !LIVE.has(booking.status)) return;
    try {
      const next = (await api.booking(token)).booking;
      if (JSON.stringify(next) !== JSON.stringify(booking)) { booking = next; draw(); }
    } catch { /* keep showing the last known state */ }
  }, POLL_MS);
  return () => clearInterval(timer);
}
