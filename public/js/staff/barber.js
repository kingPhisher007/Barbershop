import { ApiError } from '../api.js';
import { fill, h } from '../dom.js';
import { addDays, longDate, todayStr, weekdayShort } from '../format.js';
import { staff } from './api.js';
import { connectLive } from './live.js';
import { busy, confirmButton, field, telHref, toast, whatsappHref } from './ui.js';

const TABS = [['bookings', 'Bookings'], ['profile', 'Profile'], ['hours', 'Hours'], ['timeoff', 'Time off'], ['photos', 'Photos']];
const STATUS_LABEL = { requested: 'Needs your answer', confirmed: 'Confirmed', in_chair: 'In the chair', done: 'Done', no_show: 'Missed', cancelled: 'Cancelled', declined: 'Declined' };
const STATUS_TONE = { requested: '', confirmed: 'chip-solid', in_chair: 'chip-solid', done: 'chip-done', no_show: 'chip-bad', cancelled: 'chip-bad', declined: 'chip-bad' };

const safeImage = (url) => (typeof url === 'string' && url.startsWith('/uploads/') ? url : null);

function showFieldErrors(root, err, map = {}) {
  for (const el of root.querySelectorAll('.error')) el.textContent = '';
  for (const el of root.querySelectorAll('[aria-invalid]')) el.removeAttribute('aria-invalid');
  const id = err.field && (map[err.field] || err.field);
  const target = id && root.querySelector(`#${CSS.escape(id)}-err`);
  if (target) {
    target.textContent = err.message;
    root.querySelector(`#${CSS.escape(id)}`)?.setAttribute('aria-invalid', 'true');
    root.querySelector(`#${CSS.escape(id)}`)?.focus();
    return true;
  }
  return false;
}

export async function barberView(root, { user, setTitle }) {
  let tab = 'bookings';
  let pending = 0;
  const panelBox = h('div', { class: 'panel-box' });
  const tabBar = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Sections' });
  let panel = null;
  let stopLive = () => {};

  const first = user.name.split(' ')[0];
  function title() { setTitle(pending ? `(${pending}) Bookings` : 'Bookings'); }

  function drawTabs() {
    fill(tabBar, TABS.map(([id, label]) => h('button', {
      class: 'tab', type: 'button', role: 'tab', 'aria-selected': String(id === tab),
      onClick: () => openTab(id),
    }, label, id === 'bookings' && pending > 0 && h('span', { class: 'count', 'aria-label': `${pending} waiting` }, pending))));
  }

  async function openTab(id) {
    tab = id;
    drawTabs();
    const builders = { bookings: bookingsPanel, profile: profilePanel, hours: hoursPanel, timeoff: timeOffPanel, photos: photosPanel };
    panel = builders[id]({ setPending: (n) => { pending = n; drawTabs(); title(); } });
    fill(panelBox, panel.el);
    try { await panel.load(); } catch (e) {
      if (e instanceof ApiError && e.status === 401) return;
      fill(panelBox, h('div', { class: 'empty' }, e.message, ' ', h('button', { class: 'more-days', type: 'button', onClick: () => openTab(id) }, 'Try again')));
    }
  }

  fill(root, h('div', { class: 'wrap page' },
    h('div', { class: 'dash-head' }, h('h1', { class: 'display' }, `Hi ${first}`)),
    tabBar, panelBox));
  title();
  await openTab('bookings');

  // Live: new requests appear without reloading.
  stopLive = connectLive((name) => {
    if (name === 'booking_requested') toast('New booking request', 'good');
    if (tab === 'bookings' && panel?.refresh) panel.refresh().catch(() => {});
  });
  return () => stopLive();
}

// ================= Bookings =================
function bookingsPanel({ setPending }) {
  const el = h('div', { class: 'panel' });
  const reqBox = h('section', { 'aria-labelledby': 'h-req' });
  const dayBox = h('section', { 'aria-labelledby': 'h-day' });
  fill(el, reqBox, dayBox);
  let date = todayStr();
  let requests = [];
  let day = [];

  async function decide(b, action, button) {
    await busy(button, '...', async () => {
      try {
        await staff[action](b.id);
        const first = b.customer.name.split(' ')[0];
        toast(action === 'confirm' ? `Confirmed. ${first} has been told.` : `Declined. ${first} has been told.`, 'good');
      } catch (e) {
        toast(e.code === 'invalid_state' ? 'That booking was already decided.' : e.message, 'bad');
      }
    });
    await load();
  }

  const contact = (c) => h('span', { class: 'contact' },
    h('a', { href: telHref(c.phone) }, c.phone),
    h('a', { href: whatsappHref(c.phone), target: '_blank', rel: 'noopener' }, 'WhatsApp'));

  function requestCard(b) {
    const accept = h('button', { class: 'btn btn-small', type: 'button' }, 'Confirm');
    accept.addEventListener('click', () => decide(b, 'confirm', accept));
    const decline = confirmButton({ label: 'Decline', confirmLabel: 'Tap again to decline', onConfirm: (btn) => decide(b, 'decline', btn) });
    return h('article', { class: 'req-card' },
      h('div', { class: 'req-when' },
        h('b', null, b.start_label),
        h('span', null, b.date === todayStr() ? 'Today' : longDate(b.date))),
      h('div', { class: 'req-main' },
        h('div', { class: 'req-name' }, b.customer.name),
        h('div', { class: 'muted' }, `${b.service.name}, ${b.duration_min} min, ${b.price_label}`),
        contact(b.customer)),
      h('div', { class: 'req-actions' }, accept, decline));
  }

  function entry(b) {
    return h('li', { class: `entry${['cancelled', 'declined'].includes(b.status) ? ' dim' : ''}` },
      h('div', { class: 'entry-time' }, h('b', null, b.start_label), h('span', null, b.end_label)),
      h('div', { class: 'entry-main' },
        h('div', { class: 'req-name' }, b.customer.name),
        h('div', { class: 'muted' }, `${b.service.name}, ${b.price_label}`),
        contact(b.customer)),
      h('span', { class: `chip ${STATUS_TONE[b.status] || ''}` }, STATUS_LABEL[b.status] || b.status));
  }

  function draw() {
    const active = day.filter((b) => !['cancelled', 'declined'].includes(b.status));
    const inactive = day.filter((b) => ['cancelled', 'declined'].includes(b.status));
    fill(reqBox,
      h('h2', { id: 'h-req', class: 'sec-title' }, 'Requests', requests.length > 0 && h('span', { class: 'count' }, requests.length)),
      requests.length
        ? h('div', { class: 'req-list' }, requests.map(requestCard))
        : h('div', { class: 'empty' }, 'No requests waiting. New ones appear here the moment someone books.'));

    const isToday = date === todayStr();
    fill(dayBox,
      h('div', { class: 'day-nav' },
        h('h2', { id: 'h-day', class: 'sec-title' }, isToday ? 'Today' : longDate(date), isToday && h('small', null, longDate(date))),
        h('div', { class: 'day-buttons' },
          h('button', { class: 'btn btn-ghost btn-small', type: 'button', 'aria-label': 'Previous day', onClick: () => { date = addDays(date, -1); load(); } }, 'Previous'),
          !isToday && h('button', { class: 'btn btn-ghost btn-small', type: 'button', onClick: () => { date = todayStr(); load(); } }, 'Today'),
          h('button', { class: 'btn btn-ghost btn-small', type: 'button', 'aria-label': 'Next day', onClick: () => { date = addDays(date, 1); load(); } }, 'Next'))),
      active.length
        ? h('ul', { class: 'entries' }, active.map(entry))
        : h('div', { class: 'empty' }, isToday ? 'Nothing booked for today yet.' : `Nothing booked for ${weekdayShort(date)}.`),
      inactive.length > 0 && h('details', { class: 'more' }, h('summary', null, `Cancelled and declined (${inactive.length})`), h('ul', { class: 'entries' }, inactive.map(entry))));
  }

  async function load() {
    const [r, d] = await Promise.all([staff.requests(), staff.bookings(date)]);
    requests = r.requests;
    day = d.bookings;
    setPending(requests.length);
    draw();
  }
  return { el, load, refresh: load };
}

// ================= Profile =================
function profilePanel() {
  const el = h('div', { class: 'panel' });
  async function load() {
    const { barber } = await staff.profile();
    const inp = (attrs) => h('input', attrs);
    const name = inp({ type: 'text', value: barber.display_name, maxlength: '60' });
    const specialty = inp({ type: 'text', value: barber.specialty, maxlength: '80' });
    const bio = h('textarea', { rows: '4', maxlength: '600' }, barber.bio || '');
    const avg = inp({ type: 'number', value: barber.avg_cut_min, min: '10', max: '120', inputmode: 'numeric' });
    const buffer = inp({ type: 'number', value: barber.buffer_min, min: '0', max: '30', inputmode: 'numeric' });
    const phone = inp({ type: 'tel', value: barber.public_phone || '', inputmode: 'tel', placeholder: '024 123 4567' });
    const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
    const save = h('button', { class: 'btn', type: 'submit' }, 'Save profile');
    const form = h('form', { class: 'form-card', novalidate: true },
      field('display_name', 'Name customers see', name),
      field('specialty', 'What you are best at', specialty, { hint: 'For example: Fades and tapers.' }),
      field('bio', 'About you', bio, { hint: 'A few lines. Shown on your profile page.' }),
      h('div', { class: 'two' },
        field('avg_cut_min', 'Average cut (minutes)', avg, { hint: 'Customers see times in steps of this length. Bookings already made keep their length.' }),
        field('buffer_min', 'Gap between customers (minutes)', buffer, { hint: 'Time to clean up before the next person.' })),
      field('public_phone', 'Phone number on your profile', phone, { hint: 'Optional. Leave empty to show none.' }),
      error, save);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.hidden = true;
      await busy(save, 'Saving', async () => {
        try {
          await staff.saveProfile({
            display_name: name.value.trim(), specialty: specialty.value.trim(), bio: bio.value.trim(),
            avg_cut_min: Number(avg.value), buffer_min: Number(buffer.value), public_phone: phone.value.trim() || null,
          });
          showFieldErrors(form, {});
          toast('Profile saved', 'good');
        } catch (err) {
          if (!showFieldErrors(form, err)) { error.textContent = err.message; error.hidden = false; }
        }
      });
    });
    fill(el, form);
  }
  return { el, load };
}

// ================= Hours =================
const toMin = (v) => { const [hh, mm] = v.split(':').map(Number); return hh * 60 + mm; };
const toVal = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const ORDER = [1, 2, 3, 4, 5, 6, 0];
const DAY_NAME = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function hoursPanel() {
  const el = h('div', { class: 'panel' });
  async function load() {
    const { hours } = await staff.profile();
    const week = Object.fromEntries(ORDER.map((d) => [d, []]));
    for (const r of hours) week[r.weekday].push({ start: toVal(r.start_min), end: toVal(r.end_min % 1440) });
    const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
    const rowsBox = h('div', { class: 'hours-grid' });
    const save = h('button', { class: 'btn', type: 'button' }, 'Save hours');

    function drawRows() {
      fill(rowsBox, ORDER.map((d) => {
        const ranges = week[d];
        return h('div', { class: 'hours-row' },
          h('div', { class: 'hours-day' }, DAY_NAME[d]),
          h('div', { class: 'hours-ranges' },
            ranges.length === 0 && h('span', { class: 'muted' }, 'Closed'),
            ranges.map((r, i) => {
              const s = h('input', { type: 'time', value: r.start, step: '300', 'aria-label': `${DAY_NAME[d]} opens` });
              const e = h('input', { type: 'time', value: r.end, step: '300', 'aria-label': `${DAY_NAME[d]} closes` });
              s.addEventListener('change', () => { r.start = s.value; });
              e.addEventListener('change', () => { r.end = e.value; });
              return h('div', { class: 'range' }, s, h('span', { class: 'muted' }, 'to'), e,
                h('button', { class: 'link', type: 'button', onClick: () => { ranges.splice(i, 1); drawRows(); } }, 'Remove'));
            }),
            h('button', { class: 'link', type: 'button', onClick: () => { ranges.push({ start: '09:00', end: '18:00' }); drawRows(); } }, ranges.length ? 'Add another range' : 'Add hours')));
      }));
    }
    drawRows();

    const copyMon = h('button', { class: 'btn btn-ghost btn-small', type: 'button' }, 'Copy Monday to Tuesday to Saturday');
    copyMon.addEventListener('click', () => {
      for (const d of [2, 3, 4, 5, 6]) week[d] = week[1].map((r) => ({ ...r }));
      drawRows();
      toast('Copied. Save to keep it.');
    });

    save.addEventListener('click', async () => {
      error.hidden = true;
      const out = [];
      for (const d of ORDER) {
        for (const r of week[d]) {
          if (!r.start || !r.end) { error.textContent = `${DAY_NAME[d]}: fill in both times, or remove the range.`; error.hidden = false; return; }
          const s = toMin(r.start);
          let e = toMin(r.end);
          if (e === 0) e = 1440;
          if (s >= e) { error.textContent = `${DAY_NAME[d]}: opening time must be before closing time.`; error.hidden = false; return; }
          out.push({ weekday: d, start_min: s, end_min: e });
        }
      }
      await busy(save, 'Saving', async () => {
        try {
          await staff.saveHours(out);
          toast('Hours saved', 'good');
        } catch (err) { error.textContent = err.message; error.hidden = false; }
      });
    });

    fill(el, h('div', { class: 'form-card' },
      h('p', { class: 'muted' }, 'Customers can only book inside these hours. A day with no hours shows as closed.'),
      rowsBox, copyMon, error, save));
  }
  return { el, load };
}

// ================= Time off =================
function timeOffPanel() {
  const el = h('div', { class: 'panel' });
  async function load() {
    const { time_off: list } = await staff.profile();
    const date = h('input', { type: 'date', min: todayStr(), required: true });
    const reason = h('input', { type: 'text', maxlength: '100', placeholder: 'Optional' });
    const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
    const add = h('button', { class: 'btn', type: 'submit' }, 'Close this day');
    const form = h('form', { class: 'form-card', novalidate: true },
      h('p', { class: 'muted' }, 'A day off stops new bookings for that day. Bookings already made are not cancelled: you decide what to do with them.'),
      h('div', { class: 'two' }, field('to-date', 'Date', date), field('to-reason', 'Reason', reason)),
      error, add);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.hidden = true;
      if (!date.value) { error.textContent = 'Pick a date.'; error.hidden = false; return; }
      await busy(add, 'Saving', async () => {
        try {
          const res = await staff.addTimeOff(date.value, reason.value.trim());
          const open = Number(res.open_bookings_that_day || 0);
          toast(open ? `Day closed. ${open} booking${open === 1 ? '' : 's'} that day still need a decision.` : 'Day closed', open ? '' : 'good');
          await load();
        } catch (err) { error.textContent = err.message; error.hidden = false; }
      });
    });
    fill(el, form,
      h('h2', { class: 'sec-title' }, 'Days off'),
      list.length
        ? h('ul', { class: 'entries' }, list.map((t) => h('li', { class: 'entry' },
          h('div', { class: 'entry-time' }, h('b', null, longDate(t.date))),
          h('div', { class: 'entry-main muted' }, t.reason || 'No reason given'),
          confirmButton({ label: 'Remove', confirmLabel: 'Tap again to remove', onConfirm: async () => {
            try { await staff.removeTimeOff(t.id); toast('Day reopened', 'good'); await load(); } catch (err) { toast(err.message, 'bad'); }
          } }))))
        : h('div', { class: 'empty' }, 'No days off coming up.'));
  }
  return { el, load };
}

// ================= Photos =================
const MAX_BYTES = 5 * 1024 * 1024;

function photosPanel() {
  const el = h('div', { class: 'panel' });
  async function load() {
    const { portfolio } = await staff.profile();
    const file = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
    const caption = h('input', { type: 'text', maxlength: '100', placeholder: 'Optional, for example: Skin fade' });
    const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
    const send = h('button', { class: 'btn', type: 'submit' }, 'Upload photo');
    const form = h('form', { class: 'form-card', novalidate: true },
      h('p', { class: 'muted' }, 'Show your best work. JPG, PNG or WebP, up to 5 MB, and up to 24 photos.'),
      field('photo-file', 'Photo', file),
      field('photo-caption', 'Caption', caption),
      error, send);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.hidden = true;
      const f = file.files[0];
      if (!f) { error.textContent = 'Choose a photo first.'; error.hidden = false; return; }
      if (f.size > MAX_BYTES) { error.textContent = 'That photo is over 5 MB. Choose a smaller one.'; error.hidden = false; return; }
      const fd = new FormData();
      fd.append('image', f);
      if (caption.value.trim()) fd.append('caption', caption.value.trim());
      await busy(send, 'Uploading', async () => {
        try {
          await staff.uploadPhoto(fd);
          toast('Photo added', 'good');
          await load();
        } catch (err) {
          error.textContent = err.code === 'unsupported_media' ? 'That file is not a JPG, PNG or WebP image.'
            : err.code === 'portfolio_full' ? 'You have 24 photos already. Remove one to add another.' : err.message;
          error.hidden = false;
        }
      });
    });
    fill(el, form,
      h('h2', { class: 'sec-title' }, 'Your photos', portfolio.length > 0 && h('small', null, `${portfolio.length} of 24`)),
      portfolio.length
        ? h('div', { class: 'work' }, portfolio.map((p) => h('figure', null,
          safeImage(p.url) && h('img', { src: p.url, alt: p.caption || 'Your work', loading: 'lazy' }),
          h('figcaption', null, p.caption || ''),
          confirmButton({ label: 'Remove', confirmLabel: 'Tap again to remove', onConfirm: async () => {
            try { await staff.removePhoto(p.id); toast('Photo removed', 'good'); await load(); } catch (err) { toast(err.message, 'bad'); }
          } }))))
        : h('div', { class: 'empty' }, 'No photos yet. Customers see these on your profile.'));
  }
  return { el, load };
}
