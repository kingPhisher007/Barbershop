// Clerk desk: Incoming (requests waiting for the clerk) and Day (every booking, move/cancel, phone-in bookings).
import { api } from '../api.js';
import { fill, h } from '../dom.js';
import { addDays, longDate, todayStr, weekdayShort } from '../format.js';
import { staff } from './api.js';
import { busy, field, telHref, toast, whatsappHref } from './ui.js';

const STATUS_LABEL = { requested: 'Waiting', confirmed: 'Confirmed', in_chair: 'In the chair', done: 'Done', no_show: 'Missed', cancelled: 'Cancelled', declined: 'Declined' };
const STATUS_TONE = { requested: '', confirmed: 'chip-solid', in_chair: 'chip-solid', done: 'chip-done', no_show: 'chip-bad', cancelled: 'chip-bad', declined: 'chip-bad' };
const first = (n) => String(n).split(' ')[0];
let uid = 0;
const nextId = (p) => `${p}-${++uid}`;

const contact = (c) => h('span', { class: 'contact' },
  h('a', { href: telHref(c.phone) }, c.phone),
  h('a', { href: whatsappHref(c.phone), target: '_blank', rel: 'noopener' }, 'WhatsApp'));

/** Free times for a barber, service and date, as buttons. onPick(start_min). `current` marks the time the booking has now. */
function slotPicker({ onPick }) {
  const el = h('div', { class: 'slots', role: 'group', 'aria-label': 'Available times' });
  let picked = null;
  async function load(barberId, serviceId, date) {
    picked = null;
    onPick(null);
    if (!barberId || !serviceId || !date) { fill(el, h('div', { class: 'muted' }, 'Pick a barber, service and day first.')); return; }
    fill(el, h('div', { class: 'muted' }, 'Loading times'));
    try {
      const { slots } = await api.slots(barberId, date, serviceId);
      if (!slots.length) { fill(el, h('div', { class: 'muted' }, 'Closed that day.')); return; }
      fill(el, slots.map((s) => h('button', {
        class: 'slot', type: 'button', disabled: !s.available, 'aria-pressed': 'false',
        onClick: (ev) => {
          picked = s.start_min;
          for (const b of el.querySelectorAll('.slot')) b.setAttribute('aria-pressed', String(b === ev.currentTarget));
          onPick(picked);
        },
      }, s.label)));
    } catch (e) { fill(el, h('div', { class: 'form-error' }, e.message)); }
  }
  return { el, load };
}

const barberSelect = (barbers, value) => h('select', null, barbers.filter((b) => !b.is_walkin_chair)
  .map((b) => h('option', { value: b.id, selected: b.id === value }, b.display_name)));

/** Inline form to move a booking to another time and/or barber. */
function moveForm(b, { barbers, done }) {
  const barber = barberSelect(barbers, b.barber.id);
  const date = h('input', { type: 'date', value: b.date, min: todayStr() });
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  let start = null;
  const save = h('button', { class: 'btn btn-small', type: 'button', disabled: true }, 'Move booking');
  const picker = slotPicker({ onPick: (m) => { start = m; save.disabled = m === null; } });
  const reload = () => picker.load(Number(barber.value), b.service.id, date.value);
  barber.addEventListener('change', reload);
  date.addEventListener('change', reload);
  save.addEventListener('click', () => busy(save, 'Moving', async () => {
    error.hidden = true;
    try {
      await staff.rescheduleBooking(b.id, { barber_id: Number(barber.value), date: date.value, start_min: start });
      toast(b.status === 'confirmed' ? await say('Moved.', first(b.customer.name)) : `Moved. Confirm it to tell ${first(b.customer.name)}.`, 'good');
      await done();
    } catch (e) {
      error.textContent = e.code === 'slot_unavailable' ? 'That time was just taken. Pick another.' : e.message;
      error.hidden = false;
      if (e.code === 'slot_unavailable') reload();
    }
  }));
  reload();
  return h('div', { class: 'inline-form' },
    h('div', { class: 'two' }, field(nextId('mv-barber'), 'Barber', barber), field(nextId('mv-date'), 'Day', date)),
    h('div', { class: 'field' }, h('label', null, 'New time'), picker.el),
    error, save);
}

/** Inline form that asks for an optional reason, then runs act(reason). */
function reasonForm({ label, placeholder, act }) {
  const reason = h('input', { type: 'text', maxlength: '120', placeholder });
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const go = h('button', { class: 'btn btn-small', type: 'button' }, label);
  go.addEventListener('click', () => busy(go, 'Sending', async () => {
    try { await act(reason.value.trim()); } catch (e) { error.textContent = e.message; error.hidden = false; }
  }));
  return h('div', { class: 'inline-form' }, field(nextId('reason'), 'Reason (the customer sees it)', reason), error, go);
}

/** What happened, and whether the customer gets a text about it. The barber sees it on their schedule either way. */
async function say(done, customer) {
  const { messages } = await api.shop();
  return messages ? `${done} ${customer} gets a text.` : `${done} Texts are off, so let ${customer} know.`;
}

/** One booking as a card with the clerk's actions. ctx: {barbers, reload, incoming} */
function bookingCard(b, ctx) {
  const box = h('div', { class: 'inline-slot' });
  const open = (name, build) => {
    if (box.dataset.open === name) { box.dataset.open = ''; fill(box); return; }
    box.dataset.open = name;
    fill(box, build());
  };
  const afterAction = async () => { box.dataset.open = ''; fill(box); await ctx.reload(); };
  const actions = [];

  if (b.status === 'requested') {
    const ok = h('button', { class: 'btn btn-small', type: 'button' }, 'Confirm and send to barber');
    ok.addEventListener('click', () => busy(ok, '...', async () => {
      try {
        await staff.confirmBooking(b.id);
        toast(await say('Confirmed.', first(b.customer.name)), 'good');
      } catch (e) { toast(e.code === 'invalid_state' ? 'That booking was already decided.' : e.message, 'bad'); }
      await ctx.reload();
    }));
    actions.push(ok);
  }
  if (b.status === 'requested' || b.status === 'confirmed') {
    actions.push(h('button', { class: 'btn btn-ghost btn-small', type: 'button', onClick: () => open('move', () => moveForm(b, { barbers: ctx.barbers, done: afterAction })) }, 'Change time or barber'));
  }
  if (b.status === 'requested') {
    actions.push(h('button', { class: 'btn btn-ghost btn-small', type: 'button', onClick: () => open('decline', () => reasonForm({
      label: 'Decline and tell customer', placeholder: 'For example: Kojo is out that afternoon',
      act: async (reason) => { await staff.declineBooking(b.id, reason); toast(await say('Declined.', first(b.customer.name)), 'good'); await afterAction(); },
    })) }, 'Decline'));
  }
  if (b.status === 'confirmed') {
    actions.push(h('button', { class: 'btn btn-ghost btn-small', type: 'button', onClick: () => open('cancel', () => reasonForm({
      label: 'Cancel booking', placeholder: 'Optional',
      act: async (reason) => { await staff.cancelBooking(b.id, reason); toast(await say('Cancelled.', first(b.customer.name)), 'good'); await afterAction(); },
    })) }, 'Cancel booking'));
  }

  return h('article', { class: `req-card${b.status === 'requested' ? '' : ' calm'}` },
    h('div', { class: 'req-when' },
      h('b', null, b.start_label),
      h('span', null, b.date === todayStr() ? 'Today' : longDate(b.date))),
    h('div', { class: 'req-main' },
      h('div', { class: 'req-name' }, b.customer.name, ' ', h('span', { class: `chip ${STATUS_TONE[b.status] || ''}` }, STATUS_LABEL[b.status] || b.status)),
      h('div', { class: 'muted' }, `${b.service.name} with ${b.barber.display_name}, ${b.duration_min} min, ${b.price_label}`),
      contact(b.customer)),
    h('div', { class: 'req-actions' }, actions),
    h('div', { class: 'req-extra' }, box));
}

// ================= Incoming =================
export async function incomingPanel(root, { setIncoming }) {
  const list = h('div', { class: 'req-list' });
  let barbers = [];
  async function load() {
    const [inc, bar] = await Promise.all([staff.incoming(), barbers.length ? { barbers } : staff.clerkBarbers()]);
    barbers = bar.barbers;
    setIncoming(inc.incoming.length);
    fill(list, inc.incoming.length
      ? inc.incoming.map((b) => bookingCard(b, { barbers, reload: load }))
      : h('div', { class: 'empty' }, 'Nothing waiting. New requests appear here the moment someone books.'));
  }
  fill(root, h('div', { class: 'panel' },
    h('section', null,
      h('h2', { class: 'sec-title' }, 'Incoming'),
      h('p', { class: 'muted' }, 'Work out each request, then confirm it. Confirming sends it to the barber and tells the customer.'),
      list)));
  await load();
  return { refresh: load };
}

// ================= Day =================
export async function dayPanel(root, { setIncoming }) {
  let date = todayStr();
  let barbers = [];
  let bookings = [];
  const head = h('div', { class: 'day-nav' });
  const body = h('div', { class: 'panel' });
  const formBox = h('div', null);
  const newBtn = h('button', { class: 'btn', type: 'button' }, 'New booking (phone-in)');
  newBtn.addEventListener('click', () => {
    if (formBox.hasChildNodes()) { fill(formBox); return; }
    fill(formBox, newBookingForm({ barbers, date, done: async () => { fill(formBox); await load(); } }));
  });

  function draw() {
    const isToday = date === todayStr();
    fill(head,
      h('h2', { class: 'sec-title' }, isToday ? 'Today' : longDate(date), isToday && h('small', null, longDate(date))),
      h('div', { class: 'day-buttons' },
        h('button', { class: 'btn btn-ghost btn-small', type: 'button', onClick: () => { date = addDays(date, -1); load(); } }, 'Previous'),
        !isToday && h('button', { class: 'btn btn-ghost btn-small', type: 'button', onClick: () => { date = todayStr(); load(); } }, 'Today'),
        h('button', { class: 'btn btn-ghost btn-small', type: 'button', onClick: () => { date = addDays(date, 1); load(); } }, 'Next')));
    const groups = new Map();
    for (const b of bookings) {
      if (!groups.has(b.barber.id)) groups.set(b.barber.id, { name: b.barber.display_name, items: [] });
      groups.get(b.barber.id).items.push(b);
    }
    fill(body,
      h('div', { class: 'clerk-head' }, head, newBtn), formBox,
      groups.size
        ? [...groups.values()].map((g) => h('section', null, h('h3', { class: 'sub-title' }, g.name),
          h('div', { class: 'req-list' }, g.items.map((b) => bookingCard(b, { barbers, reload: load })))))
        : h('div', { class: 'empty' }, `No bookings for ${weekdayShort(date)} ${longDate(date)}.`));
  }

  async function load() {
    const [day, bar, inc] = await Promise.all([staff.dayBookings(date), staff.clerkBarbers(), staff.incoming()]);
    bookings = day.bookings;
    barbers = bar.barbers;
    setIncoming(inc.incoming.length);
    draw();
  }
  fill(root, body);
  await load();
  return { refresh: load };
}

/** Book on a customer's behalf. Confirmed at once. */
function newBookingForm({ barbers, date: startDate, done }) {
  const name = h('input', { type: 'text', maxlength: '60', autocomplete: 'off' });
  const phone = h('input', { type: 'tel', inputmode: 'tel', placeholder: '024 123 4567', autocomplete: 'off' });
  const barber = barberSelect(barbers, null);
  const service = h('select', null);
  const date = h('input', { type: 'date', value: startDate < todayStr() ? todayStr() : startDate, min: todayStr() });
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  let start = null;
  const save = h('button', { class: 'btn', type: 'submit', disabled: true }, 'Book and tell both');
  const picker = slotPicker({ onPick: (m) => { start = m; save.disabled = m === null; } });

  async function loadServices() {
    const { services } = await api.services(Number(barber.value));
    fill(service, services.map((s) => h('option', { value: s.id }, `${s.name} (${s.duration_min} min, ${s.price_label})`)));
    reloadSlots();
  }
  const reloadSlots = () => picker.load(Number(barber.value), Number(service.value), date.value);
  barber.addEventListener('change', () => loadServices().catch(() => {}));
  service.addEventListener('change', reloadSlots);
  date.addEventListener('change', reloadSlots);

  const form = h('form', { class: 'form-card', novalidate: true },
    h('div', { class: 'two' }, field(nextId('nb-name'), 'Customer name', name), field(nextId('nb-phone'), 'Phone', phone)),
    h('div', { class: 'three' }, field(nextId('nb-barber'), 'Barber', barber), field(nextId('nb-service'), 'Service', service), field(nextId('nb-date'), 'Day', date)),
    h('div', { class: 'field' }, h('label', null, 'Time'), picker.el),
    error, save);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.hidden = true;
    if (name.value.trim().length < 2) { error.textContent = 'Enter the customer\'s name.'; error.hidden = false; return; }
    if (!phone.value.trim()) { error.textContent = 'Enter the customer\'s phone so we can tell them.'; error.hidden = false; return; }
    await busy(save, 'Booking', async () => {
      try {
        await staff.createBooking({ barber_id: Number(barber.value), service_id: Number(service.value), date: date.value, start_min: start, name: name.value.trim(), phone: phone.value.trim() });
        toast(await say('Booked.', first(name.value)), 'good');
        await done();
      } catch (err) {
        error.textContent = err.code === 'slot_unavailable' ? 'That time was just taken. Pick another.' : err.message;
        error.hidden = false;
        if (err.code === 'slot_unavailable') reloadSlots();
      }
    });
  });
  loadServices().catch((err) => { error.textContent = err.message; error.hidden = false; });
  return form;
}
