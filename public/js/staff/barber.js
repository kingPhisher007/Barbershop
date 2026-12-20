import { ApiError } from '../api.js';
import { fill, h } from '../dom.js';
import { addDays, longDate, todayStr, weekdayShort } from '../format.js';
import { staff } from './api.js';
import { connectLive } from './live.js';
import { busy, confirmButton, field, telHref, toast, whatsappHref } from './ui.js';

const TABS = [['schedule', 'Schedule'], ['profile', 'Profile'], ['photos', 'Photos']];
const STATUS_LABEL = { confirmed: 'Confirmed', in_chair: 'In the chair', done: 'Done', no_show: 'Missed', cancelled: 'Cancelled' };
const STATUS_TONE = { confirmed: 'chip-solid', in_chair: 'chip-solid', done: 'chip-done', no_show: 'chip-bad', cancelled: 'chip-bad' };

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
  let tab = 'schedule';
  const panelBox = h('div', { class: 'panel-box' });
  const tabBar = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Sections' });
  let panel = null;
  let stopLive = () => {};
  const first = user.name.split(' ')[0];
  setTitle('Schedule');

  function drawTabs() {
    fill(tabBar, TABS.map(([id, label]) => h('button', {
      class: 'tab', type: 'button', role: 'tab', 'aria-selected': String(id === tab),
      onClick: () => openTab(id),
    }, label)));
  }

  async function openTab(id) {
    tab = id;
    drawTabs();
    const builders = { schedule: schedulePanel, profile: profilePanel, photos: photosPanel };
    panel = builders[id]();
    fill(panelBox, panel.el);
    try { await panel.load(); } catch (e) {
      if (e instanceof ApiError && e.status === 401) return;
      fill(panelBox, h('div', { class: 'empty' }, e.message, ' ', h('button', { class: 'more-days', type: 'button', onClick: () => openTab(id) }, 'Try again')));
    }
  }

  fill(root, h('div', { class: 'wrap page' },
    h('div', { class: 'dash-head' }, h('h1', { class: 'display' }, `Hi ${first}`)),
    tabBar, panelBox));
  await openTab('schedule');

  // Live: a booking the clerk sends you appears without reloading.
  stopLive = connectLive((name) => {
    if (name === 'booking_forwarded') toast('New booking on your schedule', 'good');
    if (tab === 'schedule' && panel?.refresh) panel.refresh().catch(() => {});
  });
  return () => stopLive();
}

// ================= Schedule (read only) =================
function schedulePanel() {
  const el = h('div', { class: 'panel' });
  const dayBox = h('section', { 'aria-labelledby': 'h-day' });
  fill(el, dayBox);
  let date = todayStr();
  let day = [];

  const contact = (c) => h('span', { class: 'contact' },
    h('a', { href: telHref(c.phone) }, c.phone),
    h('a', { href: whatsappHref(c.phone), target: '_blank', rel: 'noopener' }, 'WhatsApp'));

  function entry(b) {
    return h('li', { class: `entry${b.status === 'cancelled' ? ' dim' : ''}` },
      h('div', { class: 'entry-time' }, h('b', null, b.start_label), h('span', null, b.end_label)),
      h('div', { class: 'entry-main' },
        h('div', { class: 'req-name' }, b.customer.name),
        h('div', { class: 'muted' }, `${b.service.name}, ${b.price_label}`),
        contact(b.customer)),
      h('span', { class: `chip ${STATUS_TONE[b.status] || ''}` }, STATUS_LABEL[b.status] || b.status));
  }

  function draw() {
    const active = day.filter((b) => b.status !== 'cancelled');
    const cancelled = day.filter((b) => b.status === 'cancelled');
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
        : h('div', { class: 'empty' }, isToday ? 'Nothing on your schedule today yet.' : `Nothing on your schedule for ${weekdayShort(date)}.`),
      cancelled.length > 0 && h('details', { class: 'more' }, h('summary', null, `Cancelled (${cancelled.length})`), h('ul', { class: 'entries' }, cancelled.map(entry))),
      h('p', { class: 'muted note' }, 'The clerk handles bookings, hours and days off. Talk to the clerk to change your schedule.'));
  }

  async function load() {
    day = (await staff.bookings(date)).bookings;
    draw();
  }
  return { el, load, refresh: load };
}

// ================= Profile =================
function profilePanel() {
  const el = h('div', { class: 'panel' });
  async function load() {
    const { barber, permissions } = await staff.profile();
    const inp = (attrs) => h('input', attrs);
    const name = inp({ type: 'text', value: barber.display_name, maxlength: '60' });
    const specialty = inp({ type: 'text', value: barber.specialty, maxlength: '80' });
    const bio = h('textarea', { rows: '4', maxlength: '600' }, barber.bio || '');
    const avg = inp({ type: 'number', value: barber.avg_cut_min, min: '10', max: '120', inputmode: 'numeric' });
    const buffer = inp({ type: 'number', value: barber.buffer_min, min: '0', max: '30', inputmode: 'numeric' });
    const phone = inp({ type: 'tel', value: barber.public_phone || '', inputmode: 'tel', placeholder: '024 123 4567' });
    const canProfile = permissions.profile;
    const canCut = permissions.hours;
    for (const i of [name, specialty, bio, phone]) i.disabled = !canProfile;
    for (const i of [avg, buffer]) i.disabled = !canCut;
    const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
    const save = h('button', { class: 'btn', type: 'submit', disabled: !canProfile && !canCut }, 'Save profile');
    const form = h('form', { class: 'form-card', novalidate: true },
      !canProfile && h('p', { class: 'muted' }, 'The clerk has switched profile editing off for your account. Ask the clerk to change anything here.'),
      field('display_name', 'Name customers see', name),
      field('specialty', 'What you are best at', specialty, { hint: 'For example: Fades and tapers.' }),
      field('bio', 'About you', bio, { hint: 'A few lines. Shown on your profile page.' }),
      h('div', { class: 'two' },
        field('avg_cut_min', 'Average cut (minutes)', avg, { hint: canCut ? 'Customers see times in steps of this length. Bookings already made keep their length.' : 'Set by the clerk.' }),
        field('buffer_min', 'Gap between customers (minutes)', buffer, { hint: canCut ? 'Time to clean up before the next person.' : 'Set by the clerk.' })),
      field('public_phone', 'Phone number on your profile', phone, { hint: 'Optional. Leave empty to show none.' }),
      error, save);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.hidden = true;
      await busy(save, 'Saving', async () => {
        try {
          const body = {};
          if (canProfile) Object.assign(body, { display_name: name.value.trim(), specialty: specialty.value.trim(), bio: bio.value.trim(), public_phone: phone.value.trim() || null });
          if (canCut) Object.assign(body, { avg_cut_min: Number(avg.value), buffer_min: Number(buffer.value) });
          await staff.saveProfile(body);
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

// ================= Photos =================
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_SIDE = 1280;

/** Phone photos are several MB. Make a web-sized copy here, so uploads are quick on mobile data. Falls back to the original. */
async function shrink(file) {
  try {
    const img = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
    const canvas = h('canvas', { width: Math.round(img.width * scale), height: Math.round(img.height * scale) });
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.82));
    return blob && (scale < 1 || blob.size < file.size) ? blob : file;
  } catch { return file; }
}

function photosPanel() {
  const el = h('div', { class: 'panel' });
  async function load() {
    const { portfolio, permissions } = await staff.profile();
    const canEdit = permissions.portfolio;
    const file = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
    const caption = h('input', { type: 'text', maxlength: '100', placeholder: 'Optional, for example: Skin fade' });
    const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
    const send = h('button', { class: 'btn', type: 'submit' }, 'Upload photo');
    const form = h('form', { class: 'form-card', novalidate: true },
      h('p', { class: 'muted' }, 'Show your best work. JPG, PNG or WebP, up to 24 photos.'),
      field('photo-file', 'Photo', file),
      field('photo-caption', 'Caption', caption),
      error, send);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.hidden = true;
      const f = file.files[0];
      if (!f) { error.textContent = 'Choose a photo first.'; error.hidden = false; return; }
      await busy(send, 'Uploading', async () => {
        try {
          const small = await shrink(f);
          if (small.size > MAX_BYTES) { error.textContent = 'That photo is too big. Choose a smaller one.'; error.hidden = false; return; }
          const fd = new FormData();
          fd.append('image', small, 'photo');
          if (caption.value.trim()) fd.append('caption', caption.value.trim());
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
    fill(el, canEdit ? form : h('div', { class: 'empty' }, 'The clerk has switched photo uploads off for your account.'),
      h('h2', { class: 'sec-title' }, 'Your photos', portfolio.length > 0 && h('small', null, `${portfolio.length} of 24`)),
      portfolio.length
        ? h('div', { class: 'work' }, portfolio.map((p) => h('figure', null,
          safeImage(p.url) && h('img', { src: p.url, alt: p.caption || 'Your work', loading: 'lazy' }),
          h('figcaption', null, p.caption || ''),
          canEdit && confirmButton({ label: 'Remove', confirmLabel: 'Tap again to remove', onConfirm: async () => {
            try { await staff.removePhoto(p.id); toast('Photo removed', 'good'); await load(); } catch (err) { toast(err.message, 'bad'); }
          } }))))
        : h('div', { class: 'empty' }, 'No photos yet. Customers see these on your profile.'));
  }
  return { el, load };
}
