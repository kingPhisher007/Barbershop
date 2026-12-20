import { fill, h } from '../dom.js';
import { longDate, todayStr } from '../format.js';
import { staff } from './api.js';
import { busy, confirmButton, field, telHref, toast } from './ui.js';

const ordinal = (n) => {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] || 'th'}`;
};
const firstName = (s) => String(s).split(' ')[0];

/** The live queue board. Returns {refresh, cleanup}; the desk owns the live connection and calls refresh. */
export async function queuePanel(root, { shop }) {
  let board = [];
  let busyNext = new Set(); // barber ids with a "next" in flight
  const grid = h('div', { class: 'board' });
  const addBox = h('div', { class: 'add-walkin', hidden: true });
  const addToggle = h('button', { class: 'btn', type: 'button', 'aria-expanded': 'false' }, 'Add walk-in');
  addToggle.addEventListener('click', () => {
    const open = addBox.hidden;
    addBox.hidden = !open;
    addToggle.setAttribute('aria-expanded', String(open));
    if (open) addBox.querySelector('input')?.focus();
  });

  // ---------- walk-in form ----------
  function drawAddForm() {
    const name = h('input', { type: 'text', maxlength: '60', autocomplete: 'off' });
    const phone = h('input', { type: 'tel', inputmode: 'tel', placeholder: 'Optional', autocomplete: 'off' });
    const select = h('select', null, board.map((b) => h('option', { value: b.barber.id, selected: b.barber.is_walkin_chair }, `${b.barber.display_name}${b.barber.is_walkin_chair ? ' (walk-in chair)' : ''}`)));
    const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
    const submit = h('button', { class: 'btn', type: 'submit' }, 'Add to queue');
    const form = h('form', { class: 'form-card', novalidate: true },
      h('div', { class: 'three' },
        field('wi-name', 'Name', name),
        field('wi-phone', 'Phone', phone),
        field('wi-barber', 'Barber', select)),
      error, submit);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.hidden = true;
      if (!name.value.trim()) { error.textContent = 'Enter the customer\'s name.'; error.hidden = false; name.focus(); return; }
      await busy(submit, 'Adding', async () => {
        try {
          const body = { name: name.value.trim(), barber_id: Number(select.value) };
          if (phone.value.trim()) body.phone = phone.value.trim();
          const res = await staff.addWalkin(body);
          toast(`${firstName(res.walkin.name)} is ${ordinal(res.position)} in line for ${firstName(res.queue.barber.display_name)}.`, 'good');
          name.value = '';
          phone.value = '';
          applyQueue(res.queue);
          name.focus();
        } catch (err) {
          error.textContent = err.code === 'no_walkin_chair' ? 'No walk-in chair is set. Pick a barber.' : err.message;
          error.hidden = false;
        }
      });
    });
    fill(addBox, form);
  }

  // ---------- one barber ----------
  function waitingRow(entry, index, chairEmpty) {
    const isBooking = entry.kind === 'booking';
    const action = isBooking
      ? confirmButton({ label: 'No show', confirmLabel: 'Tap again: no show', onConfirm: async () => { await act(() => staff.bookingStatus(entry.id, 'no_show'), `${firstName(entry.name)} marked as no show`); } })
      : confirmButton({ label: 'Left', confirmLabel: 'Tap again: left', onConfirm: async () => { await act(() => staff.walkinStatus(entry.id, 'left'), `${firstName(entry.name)} removed`); } });
    return h('li', { class: `wait-row${index === 0 ? ' is-next' : ''}` },
      h('span', { class: 'pos' }, index + 1),
      h('div', { class: 'wait-main' },
        h('div', { class: 'req-name' }, entry.name, index === 0 && h('span', { class: 'badge badge-inline' }, 'Next')),
        h('div', { class: 'muted' }, isBooking ? `Booked for ${entry.start_label}, ${entry.duration_min} min` : `Walk-in, arrived ${entry.arrival_label}`),
        entry.phone ? h('a', { class: 'tel', href: telHref(entry.phone) }, entry.phone) : h('span', { class: 'muted' }, 'No phone')),
      h('div', { class: 'wait-actions' },
        chairEmpty && index > 0 && h('button', { class: 'btn btn-ghost btn-small', type: 'button', onClick: () => seat(entry) }, 'Start now'),
        action));
  }

  function barberCard(q) {
    const { barber } = q;
    const inChair = q.in_chair[0] || null;
    const upNext = q.waiting[0] || null;
    const due = Boolean(upNext) && q.next_up_due; // a booking still far off is not called by Next
    const seatEarly = !inChair && upNext && !due;
    const label = inChair
      ? (due ? `Finish ${firstName(inChair.name)} and call ${firstName(upNext.name)}` : `Finish ${firstName(inChair.name)}`)
      : seatEarly ? `${firstName(upNext.name)} is here early: start now`
        : (upNext ? `Call ${firstName(upNext.name)} to the chair` : 'Nobody waiting');
    const nextBtn = h('button', { class: 'btn btn-block next-btn', type: 'button', disabled: (!inChair && !upNext) || busyNext.has(barber.id) }, busyNext.has(barber.id) ? 'Working' : label);
    nextBtn.addEventListener('click', () => (seatEarly
      ? busy(nextBtn, 'Working', () => seat(upNext))
      : callNext(q)));

    return h('section', { class: `bcard${barber.is_walkin_chair ? ' walkin' : ''}`, 'aria-label': barber.display_name },
      h('header', { class: 'bcard-head' },
        h('h2', null, barber.display_name),
        h('div', { class: 'bcard-meta' },
          barber.is_walkin_chair ? h('span', { class: 'badge badge-inline' }, 'Walk-in chair') : h('span', { class: 'muted' }, `Average cut ${barber.avg_cut_min} min`),
          q.pending_requests > 0 && h('span', { class: 'chip' }, `${q.pending_requests} request${q.pending_requests === 1 ? '' : 's'} waiting in Incoming`))),
      h('div', { class: `chair${inChair ? ' busy' : ''}` },
        h('small', null, 'In the chair'),
        inChair
          ? [h('div', { class: 'chair-name' }, inChair.name), h('div', { class: 'muted' }, inChair.kind === 'booking' ? `Booked for ${inChair.start_label}, ${inChair.duration_min} min` : 'Walk-in')]
          : h('div', { class: 'muted' }, 'Chair is empty')),
      nextBtn,
      h('div', { class: 'waiting' },
        h('small', null, q.waiting.length ? `Waiting (${q.waiting.length})` : 'Waiting'),
        q.waiting.length
          ? h('ol', { class: 'wait-list' }, q.waiting.map((e, i) => waitingRow(e, i, !inChair)))
          : h('div', { class: 'muted' }, 'No one is waiting.')));
  }

  // ---------- data ----------
  function draw() {
    if (!board.length) { fill(grid, h('div', { class: 'empty' }, 'No barbers are set up yet.')); return; }
    fill(grid, board.map(barberCard));
  }

  function applyQueue(queue) {
    const i = board.findIndex((b) => b.barber.id === queue.barber.id);
    if (i >= 0) board[i] = queue;
    draw();
  }

  async function load() {
    board = (await staff.board()).barbers;
    draw();
    // keep the add form's barber list current without wiping what is being typed
    if (!addBox.hasChildNodes()) drawAddForm();
  }

  async function act(fn, okMessage) {
    try {
      await fn();
      toast(okMessage, 'good');
    } catch (e) {
      toast(e.code === 'invalid_state' ? 'That already changed. The board has been refreshed.' : e.message, 'bad');
    }
    await load().catch(() => {});
  }

  // Puts one waiting person in an empty chair, whatever their place in line.
  const seat = (entry) => act(() => (entry.kind === 'booking' ? staff.bookingStatus : staff.walkinStatus)(entry.id, 'in_chair'), `${firstName(entry.name)} is in the chair`);

  async function callNext(q) {
    const id = q.barber.id;
    if (busyNext.has(id)) return;
    busyNext.add(id);
    draw();
    const expected = q.in_chair[0] ? { kind: q.in_chair[0].kind, id: q.in_chair[0].id } : null;
    try {
      const res = await staff.next(id, expected);
      const parts = [];
      if (res.completed[0]) parts.push(`${firstName(res.completed[0].name)} is done.`);
      if (res.now_in_chair) parts.push(`${firstName(res.now_in_chair.name)} is in the chair.`);
      if (res.alerted_next) {
        parts.push(!shop.messages ? `${firstName(res.alerted_next.name)} is next. Let them know.` : res.alerted_next.alerted
          ? `${firstName(res.alerted_next.name)} has been told they are next.`
          : `${firstName(res.alerted_next.name)} could not be sent a text. Call them in.`);
      }
      toast(parts.join(' ') || 'Nobody is due yet.', res.alerted_next && !res.alerted_next.alerted ? '' : 'good');
      busyNext.delete(id);
      applyQueue(res.queue);
    } catch (e) {
      busyNext.delete(id);
      toast(e.code === 'stale_queue' ? 'The queue changed while you were tapping. It has been refreshed. Check it and tap again.' : e.message, 'bad');
      await load().catch(() => {});
    }
  }

  fill(root, h('div', { class: 'clerk' },
    h('div', { class: 'clerk-head' },
      h('div', null, h('h2', { class: 'sec-title' }, 'Queue', h('small', null, longDate(todayStr())))),
      addToggle),
    addBox, grid));
  await load();
  return { refresh: load, cleanup: () => {} };
}
