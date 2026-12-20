import { api, ApiError } from '../api.js';
import { fill, h, icon } from '../dom.js';
import { addDays, dayNumber, fmtTime, longDate, todayStr, weekdayOf, weekdayShort } from '../format.js';
import { rememberBooking, setCustomerToken } from '../store.js';

const DAYS_STEP = 7;

export async function bookView(root, { shop, query, setTitle }) {
  setTitle('Book a cut');
  const [{ barbers: all }, rec] = await Promise.all([api.barbers(), api.recommendation().catch(() => ({ barber_id: null }))]);
  const barbers = all.filter((b) => !b.is_walkin_chair);
  if (!barbers.length) {
    fill(root, h('div', { class: 'wrap page' }, h('div', { class: 'empty' }, 'No barbers are taking bookings right now. Check back soon.')));
    return;
  }

  const wanted = Number(query.get('barber'));
  const S = {
    barberId: barbers.find((b) => b.id === wanted)?.id ?? barbers.find((b) => b.id === rec.barber_id)?.id ?? barbers[0].id,
    usualId: rec.barber_id,
    hours: [],
    services: [],
    serviceId: null,
    dayCount: DAYS_STEP,
    date: null,
    slots: null,
    slotsState: 'idle', // idle | loading | ready | error
    slotsError: '',
    slotReq: 0,
    startMin: null,
    name: '',
    phone: '',
    submitting: false,
    formError: '',
    fieldErrors: {},
    result: null,
    setupError: '',
  };

  const barber = () => barbers.find((b) => b.id === S.barberId);
  const service = () => S.services.find((s) => s.id === S.serviceId);
  const first = () => barber().display_name.split(' ')[0];
  const maxDays = () => Math.min(Number(shop.booking_window_days) || 30, 60) + 1;
  const dayList = () => Array.from({ length: Math.min(S.dayCount, maxDays()) }, (_, i) => addDays(todayStr(), i));
  const isOpen = (date) => S.hours.some((x) => x.weekday === weekdayOf(date));
  const chosenSlot = () => (S.slots || []).find((s) => s.start_min === S.startMin && s.available) || null;

  // ---------- sections ----------
  const secBarber = h('section', { 'aria-labelledby': 'h-barber' });
  const secService = h('section', { 'aria-labelledby': 'h-service' });
  const secDay = h('section', { 'aria-labelledby': 'h-day' });
  const secTime = h('section', { 'aria-labelledby': 'h-time' });
  const aside = h('aside', { class: 'summary', 'aria-live': 'polite' });
  const bar = h('div', { class: 'book-bar', hidden: true });
  let asideInView = false;

  // Phones: each choice moves the page on to the next step, so nobody hunts for it.
  const phone = () => matchMedia('(max-width: 720px)').matches;
  const advance = (el) => {
    if (!phone()) return;
    const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    requestAnimationFrame(() => el.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' }));
  };
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([e]) => { asideInView = e.isIntersecting; renderBar(); }, { threshold: 0.05 }).observe(aside);
  }

  /** Phones: once a time is picked, a bar at the bottom shows it and goes to the form. */
  function renderBar() {
    const svc = service();
    const slot = chosenSlot();
    bar.hidden = Boolean(S.result || !svc || !slot || asideInView);
    if (bar.hidden) return;
    fill(bar,
      h('div', { class: 'book-bar-text' },
        h('b', null, `${S.date === todayStr() ? 'Today' : longDate(S.date)}, ${slot.label}`),
        h('span', null, `${svc.name} with ${first()}, ${svc.price_label}`)),
      h('button', { class: 'btn', type: 'button', onClick: () => { advance(aside); setTimeout(() => document.getElementById('name')?.focus({ preventScroll: true }), 450); } }, 'Continue'));
  }

  const stepHead = (n, id, title, extra) => h('div', { class: 'step-head' }, h('span', { class: 'n' }, n), h('h2', { id }, title), extra && h('small', null, extra));

  function renderBarbers() {
    fill(secBarber, stepHead('01', 'h-barber', 'Barber'),
      h('div', { class: 'pick-row', role: 'group', 'aria-labelledby': 'h-barber' },
        barbers.map((b) => h('button', { class: 'pick', type: 'button', 'aria-pressed': String(b.id === S.barberId), onClick: () => selectBarber(b.id) },
          h('span', { class: 'portrait' }, h('span', { class: 'initials' }, b.initials)),
          h('span', { class: 'pick-text' },
            h('span', { class: 'name' }, b.display_name, b.id === S.usualId && h('span', { class: 'badge badge-inline' }, 'Your usual')),
            h('span', { class: 'sub' }, b.specialty),
            h('span', { class: 'sub' }, `Average cut ${b.avg_cut_min} min`))))));
  }

  function renderServices() {
    fill(secService, stepHead('02', 'h-service', 'Service'),
      h('div', { class: 'pick-row', role: 'group', 'aria-labelledby': 'h-service' },
        S.services.map((s) => h('button', { class: 'pick pick-service', type: 'button', 'aria-pressed': String(s.id === S.serviceId), onClick: () => selectService(s.id) },
          h('span', { class: 'label' }, s.name),
          h('span', { class: 'sub' }, `About ${s.duration_min} min`),
          h('span', { class: 'price' }, s.price_label)))));
  }

  function renderDays() {
    const days = dayList();
    fill(secDay, stepHead('03', 'h-day', 'Day'),
      h('div', { class: 'days', role: 'group', 'aria-labelledby': 'h-day' },
        days.map((d, i) => {
          const open = isOpen(d);
          return h('button', {
            class: 'day', type: 'button', disabled: !open, 'aria-pressed': String(d === S.date),
            'aria-label': `${i === 0 ? 'Today, ' : ''}${longDate(d)}${open ? '' : ', closed'}`,
            onClick: () => selectDate(d),
          }, h('small', null, open ? (i === 0 ? 'Today' : weekdayShort(d)) : 'Closed'), h('b', null, dayNumber(d)));
        })),
      S.dayCount < maxDays() && h('button', { class: 'more-days', type: 'button', onClick: () => { S.dayCount += DAYS_STEP; renderDays(); } }, 'Show more days'));
  }

  function renderTime() {
    const head = stepHead('04', 'h-time', 'Time', `Times match ${first()}'s average cut of ${barber().avg_cut_min} min`);
    let body;
    if (S.slotsState === 'loading' || S.slotsState === 'idle') body = h('div', { class: 'empty' }, 'Loading times');
    else if (S.slotsState === 'error') body = h('div', { class: 'empty' }, S.slotsError, ' ', h('button', { class: 'more-days', type: 'button', onClick: loadSlots }, 'Try again'));
    else if (!S.slots.length) body = h('div', { class: 'empty' }, `${first()} has no times on this day. Pick another day.`);
    else if (!S.slots.some((s) => s.available)) body = h('div', { class: 'empty' }, 'Every time on this day is taken. Pick another day.');
    else {
      body = h('div', { class: 'slots', role: 'group', 'aria-labelledby': 'h-time' },
        S.slots.map((s) => h('button', { class: 'slot', type: 'button', disabled: !s.available, 'aria-pressed': String(s.start_min === S.startMin), onClick: () => selectSlot(s.start_min) }, s.label)));
    }
    fill(secTime, head, body);
  }

  // ---------- summary ----------
  function renderAside() {
    renderBar();
    if (S.result) return renderSuccess();
    const svc = service();
    const slot = chosenSlot();
    const ready = Boolean(svc && slot);
    const nameInput = h('input', { id: 'name', type: 'text', autocomplete: 'name', maxlength: '60', value: S.name, 'aria-invalid': S.fieldErrors.name ? 'true' : null, 'aria-describedby': 'name-err' });
    const phoneInput = h('input', { id: 'phone', type: 'tel', inputmode: 'tel', autocomplete: 'tel', placeholder: '024 123 4567', value: S.phone, 'aria-invalid': S.fieldErrors.phone ? 'true' : null, 'aria-describedby': 'phone-hint phone-err' });
    nameInput.addEventListener('input', () => { S.name = nameInput.value; });
    phoneInput.addEventListener('input', () => { S.phone = phoneInput.value; });
    const submit = h('button', { class: 'btn btn-block', type: 'button', disabled: !ready || S.submitting, onClick: send }, S.submitting ? 'Sending' : 'Request booking');
    const note = !slot
      ? 'Pick a time and we will tell you when to arrive.'
      : `Please arrive by ${fmtTime(slot.start_min - (shop.arrive_early_min ?? 5))}. Your cut should be done around ${fmtTime(slot.start_min + svc.duration_min)}.`;

    fill(aside,
      h('div', { class: 'summary-head' },
        h('div', { class: 'avatar' }, barber().initials),
        h('div', null, h('h2', null, 'Your booking'), h('p', null, `with ${barber().display_name}`))),
      h('div', { class: 'rows' },
        row('Service', svc?.name ?? 'Pick a service'),
        row('Date', S.date ? (S.date === todayStr() ? `Today, ${longDate(S.date)}` : longDate(S.date)) : 'Pick a day'),
        row('Time', slot ? slot.label : 'Pick a time'),
        row('Cut takes about', svc ? `${svc.duration_min} min` : '')),
      h('div', { class: 'arrive-note' }, icon('clock', 22), h('div', null, note)),
      h('div', { class: 'total' },
        h('div', null, 'Total', h('small', null, 'Pay after your cut. No deposit.')),
        h('span', { class: 'amount' }, svc?.price_label ?? '')),
      h('div', { class: 'field' }, h('label', { for: 'name' }, 'Your name'), nameInput, h('div', { class: 'error', id: 'name-err' }, S.fieldErrors.name || '')),
      h('div', { class: 'field' }, h('label', { for: 'phone' }, 'Your phone number'), phoneInput,
        h('div', { class: 'hint', id: 'phone-hint' }, shop.messages ? 'We text you about this booking.' : 'So the shop can reach you about this booking.'),
        h('div', { class: 'error', id: 'phone-err' }, S.fieldErrors.phone || '')),
      S.formError && h('div', { class: 'form-error', role: 'alert' }, S.formError),
      submit,
      h('p', { class: 'fine' }, `${shop.messages ? 'You get a text when the shop confirms your time, and again when you\'re next.' : 'The shop confirms your time. Your booking page shows the answer.'} The shop keeps your name and number to manage your bookings.`));
  }

  const row = (k, v) => h('div', { class: 'row' }, h('span', null, k), h('span', null, v));

  function renderSuccess() {
    const { booking, manage_token: token } = S.result;
    const confirmed = booking.status === 'confirmed'; // the shop can be set to confirm at once
    const steps = [
      ['Request sent', 'The shop has your request', true],
      ['Shop confirms', confirmed ? 'Your time is held' : shop.messages ? 'You get a text' : 'Shown on your booking page', confirmed],
      ['You\'re next', shop.messages ? 'You get a text when it is nearly your turn' : 'Your booking page shows your place in line', false],
      ['Cut done', 'Pay at the shop', false],
    ];
    fill(aside, h('div', { class: 'success' },
      h('div', { class: 'success-top' },
        h('div', { class: 'check' }, icon('check', 34)),
        h('h2', { tabindex: '-1', id: 'sent-title' }, confirmed ? 'Booking confirmed' : 'Request sent'),
        h('p', null, confirmed ? `You are booked with ${first()}.` : 'The shop will confirm shortly.', h('br'), `${longDate(booking.date)} at ${booking.start_label}`)),
      h('div', { class: 'timeline' }, steps.map(([label, sub, done]) => h('div', { class: `tl${done ? ' done' : ''}` },
        h('div', { class: 'tl-rail' }, h('div', { class: 'tl-dot' }), h('div', { class: 'tl-line' })),
        h('div', { class: 'tl-text' }, h('b', null, label), h('span', null, sub))))),
      h('a', { class: 'btn btn-block', href: `/b/${token}` }, 'Track this booking'),
      h('button', { class: 'btn btn-ghost btn-block', type: 'button', onClick: reset }, 'Book another cut')));
    document.getElementById('sent-title')?.focus();
  }

  // ---------- actions ----------
  async function loadBarberData() {
    const [detail, svc] = await Promise.all([api.barber(S.barberId), api.services(S.barberId)]);
    S.hours = detail.hours;
    S.services = svc.services;
    if (!S.services.some((s) => s.id === S.serviceId)) S.serviceId = S.services[0]?.id ?? null;
    if (!S.date || !isOpen(S.date)) S.date = dayList().find(isOpen) ?? null;
  }

  async function selectBarber(id) {
    if (id === S.barberId) return;
    S.barberId = id;
    S.startMin = null;
    S.slots = null;
    S.slotsState = 'loading';
    S.formError = '';
    renderBarbers();
    renderTime();
    try {
      await loadBarberData();
    } catch (e) {
      S.slotsState = 'error';
      S.slotsError = e.message;
    }
    if (S.barberId !== id) return;
    renderBarbers(); renderServices(); renderDays(); renderAside();
    loadSlots();
    advance(secService);
  }

  function selectService(id) {
    S.serviceId = id;
    S.startMin = null;
    S.formError = '';
    renderServices();
    renderAside();
    loadSlots();
    advance(secDay);
  }

  function selectDate(date) {
    S.date = date;
    S.startMin = null;
    S.formError = '';
    renderDays();
    renderAside();
    loadSlots();
    advance(secTime);
  }

  function selectSlot(min) {
    S.startMin = min;
    S.formError = '';
    renderTime();
    renderAside();
    advance(aside);
  }

  async function loadSlots() {
    if (!S.date || !S.serviceId) {
      S.slots = [];
      S.slotsState = 'ready';
      renderTime();
      return;
    }
    const req = ++S.slotReq;
    S.slotsState = 'loading';
    renderTime();
    try {
      const res = await api.slots(S.barberId, S.date, S.serviceId);
      if (req !== S.slotReq) return;
      S.slots = res.slots;
      S.slotsState = 'ready';
      if (!chosenSlot()) S.startMin = null;
    } catch (e) {
      if (req !== S.slotReq) return;
      S.slotsState = 'error';
      S.slotsError = e.message;
    }
    renderTime();
    if (!S.result) renderAside();
  }

  async function send() {
    const slot = chosenSlot();
    if (!slot || S.submitting) return;
    S.submitting = true;
    S.formError = '';
    S.fieldErrors = {};
    renderAside();
    try {
      const res = await api.book({
        barber_id: S.barberId, service_id: S.serviceId, date: S.date, start_min: slot.start_min,
        name: S.name.trim(), phone: S.phone.trim(),
      });
      if (res.customer_token) setCustomerToken(res.customer_token);
      rememberBooking(res.manage_token);
      S.result = res;
      S.submitting = false;
      renderAside();
      loadSlots(); // the time just taken now shows as unavailable
      return;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'validation_error' && (e.field === 'name' || e.field === 'phone')) {
        S.fieldErrors[e.field] = e.field === 'phone' ? 'Enter a Ghana number like 024 123 4567.' : 'Enter your name.';
      } else if (e instanceof ApiError && e.code === 'slot_unavailable') {
        S.formError = 'That time was just taken. Pick another time.';
        S.startMin = null;
        loadSlots();
      } else if (e instanceof ApiError && e.status === 429) {
        S.formError = 'Too many requests from this connection. Wait a few minutes and try again.';
      } else {
        S.formError = e.message;
      }
    }
    S.submitting = false;
    renderAside();
    if (S.fieldErrors.name) document.getElementById('name')?.focus();
    else if (S.fieldErrors.phone) document.getElementById('phone')?.focus();
  }

  function reset() {
    S.result = null;
    S.startMin = null;
    S.formError = '';
    S.fieldErrors = {};
    renderAside();
    loadSlots();
    window.scrollTo({ top: 0 });
  }

  // ---------- first paint ----------
  fill(root, h('div', { class: 'wrap page' },
    h('a', { class: 'crumb', href: '/' }, icon('back', 16), 'Back to the shop'),
    h('div', { class: 'page-title' }, h('h1', null, 'Book a ', h('span', null, 'cut'))),
    h('div', { class: 'book-layout' }, h('div', { class: 'book-steps' }, secBarber, secService, secDay, secTime), aside), bar));
  renderBarbers();
  renderTime();
  S.slotsState = 'loading';
  try {
    await loadBarberData();
    renderServices(); renderDays(); renderAside();
    loadSlots();
  } catch (e) {
    S.slotsState = 'error';
    S.slotsError = e.message;
    renderServices(); renderDays(); renderTime(); renderAside();
  }
}
