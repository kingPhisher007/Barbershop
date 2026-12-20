import { ApiError } from '../api.js';
import { fill, h, icon } from '../dom.js';
import { installBox } from '../pwa.js';
import { addDays, longDate, todayStr, weekdayShort } from '../format.js';
import { staff } from './api.js';
import { connectLive } from './live.js';
import { busy, confirmButton, field, telHref, toast, whatsappHref } from './ui.js';

const TABS = [['schedule', 'Schedule', 'calendar'], ['profile', 'Profile', 'user'], ['photos', 'Photos', 'camera']];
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
    fill(tabBar, TABS.map(([id, label, ic]) => h('button', {
      class: 'tab', type: 'button', role: 'tab', 'aria-selected': String(id === tab),
      onClick: () => openTab(id),
    }, icon(ic, 22), h('span', null, label))));
  }

  async function openTab(id) {
    tab = id;
    drawTabs();
    setTitle(TABS.find((t) => t[0] === id)[1]);
    window.scrollTo(0, 0);
    const builders = { schedule: schedulePanel, profile: profilePanel, photos: photosPanel };
    panel = builders[id]();
    fill(panelBox, panel.el);
    try { await panel.load(); } catch (e) {
      if (e instanceof ApiError && e.status === 401) return;
      fill(panelBox, h('div', { class: 'empty' }, e.message, ' ', h('button', { class: 'more-days', type: 'button', onClick: () => openTab(id) }, 'Try again')));
    }
  }

  fill(root, h('div', { class: 'wrap page barber-home' },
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

  const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };

  /** Today: the customer in the chair, or the next one still to come. */
  function upNext(active) {
    if (date !== todayStr()) return null;
    return active.find((b) => b.status === 'in_chair') || active.find((b) => b.status === 'confirmed' && b.end_min > nowMin()) || null;
  }

  function nextCard(b) {
    return h('div', { class: 'next-card' },
      h('div', { class: 'next-label' }, b.status === 'in_chair' ? 'In your chair' : 'Up next'),
      h('div', { class: 'next-time' }, b.start_label, h('span', null, ` to ${b.end_label}`)),
      h('div', { class: 'next-name' }, b.customer.name),
      h('div', { class: 'muted' }, `${b.service.name}, ${b.price_label}`),
      h('div', { class: 'next-actions' },
        h('a', { class: 'btn', href: telHref(b.customer.phone) }, icon('phone', 18), 'Call'),
        h('a', { class: 'btn btn-ghost', href: whatsappHref(b.customer.phone), target: '_blank', rel: 'noopener' }, icon('whatsapp', 18), 'WhatsApp')));
  }

  function dayStrip() {
    const today = todayStr();
    const days = Array.from({ length: 15 }, (_, i) => addDays(today, i - 1));
    const strip = h('div', { class: 'day-strip', role: 'group', 'aria-label': 'Day' },
      days.map((d) => h('button', {
        class: 'strip-day', type: 'button', 'aria-pressed': String(d === date), 'aria-label': longDate(d),
        onClick: () => { date = d; load(); },
      }, h('small', null, d === today ? 'Today' : weekdayShort(d)), h('b', null, longDate(d).split(' ')[1]))));
    requestAnimationFrame(() => strip.querySelector('[aria-pressed="true"]')?.scrollIntoView({ inline: 'center', block: 'nearest' }));
    return strip;
  }

  function draw() {
    const active = day.filter((b) => b.status !== 'cancelled');
    const cancelled = day.filter((b) => b.status === 'cancelled');
    const isToday = date === todayStr();
    const next = upNext(active);
    const later = active.filter((b) => b !== next && !(isToday && ['done', 'no_show'].includes(b.status)));
    const finished = isToday ? active.filter((b) => ['done', 'no_show'].includes(b.status)) : [];
    const minutes = active.filter((b) => b.status !== 'no_show').reduce((n, b) => n + (b.end_min - b.start_min), 0);
    fill(dayBox,
      h('div', { class: 'day-nav' },
        h('h2', { id: 'h-day', class: 'sec-title' }, isToday ? 'Today' : longDate(date), isToday && h('small', null, longDate(date))),
        active.length > 0 && h('span', { class: 'day-count' }, `${active.length} customer${active.length === 1 ? '' : 's'}, about ${minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60 ? `${minutes % 60} min` : ''}` : `${minutes} min`}`)),
      dayStrip(),
      next && nextCard(next),
      later.length
        ? h('ul', { class: 'entries' }, later.map(entry))
        : !next && h('div', { class: 'empty' }, isToday ? 'Nothing on your schedule today yet.' : `Nothing on your schedule for ${weekdayShort(date)}.`),
      finished.length > 0 && h('details', { class: 'more' }, h('summary', null, `Finished (${finished.length})`), h('ul', { class: 'entries' }, finished.map(entry))),
      cancelled.length > 0 && h('details', { class: 'more' }, h('summary', null, `Cancelled (${cancelled.length})`), h('ul', { class: 'entries' }, cancelled.map(entry))),
      h('p', { class: 'muted note' }, 'The clerk handles bookings, hours and days off. Talk to the clerk to change your schedule.'),
      installBox('schedule'));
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
      canCut
        ? h('div', { class: 'two' },
          field('avg_cut_min', 'Average cut (minutes)', avg, { hint: 'Customers see times in steps of this length. Bookings already made keep their length.' }),
          field('buffer_min', 'Gap between customers (minutes)', buffer, { hint: 'Time to clean up before the next person.' }))
        : h('div', { class: 'locked' }, h('b', null, `Average cut ${barber.avg_cut_min} min, gap ${barber.buffer_min} min`), h('span', null, 'Set by the clerk. Ask them to change it.')),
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
    const file = h('input', { type: 'file', accept: 'image/*', class: 'visually-hidden', id: 'photo-file' });
    const preview = h('span', { class: 'photo-preview' });
    const pickLabel = h('span', { class: 'photo-pick-text' }, icon('camera', 30), h('b', null, 'Take or choose a photo'), h('small', null, 'From your camera or gallery'));
    const pick = h('label', { class: 'photo-pick', for: 'photo-file' }, preview, pickLabel);
    let url = null;
    file.addEventListener('change', () => {
      if (url) URL.revokeObjectURL(url);
      const f = file.files[0];
      url = f ? URL.createObjectURL(f) : null;
      fill(preview, url && h('img', { src: url, alt: '' }));
      pick.classList.toggle('has-photo', Boolean(url));
      pickLabel.querySelector('b').textContent = url ? 'Choose a different photo' : 'Take or choose a photo';
      send.disabled = !url;
    });
    const caption = h('input', { type: 'text', id: 'photo-caption', maxlength: '100', placeholder: 'Optional, for example: Skin fade', enterkeyhint: 'done' });
    const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
    const send = h('button', { class: 'btn btn-block', type: 'submit', disabled: true }, 'Add to my photos');
    const form = h('form', { class: 'form-card', novalidate: true },
      h('p', { class: 'muted' }, 'Show your best work. Up to 24 photos; big photos are made smaller before sending.'),
      file, pick,
      h('div', { class: 'field' }, h('label', { for: 'photo-caption' }, 'Caption'), caption),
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
