// Editors for a barber's working hours and days off. Used on the clerk's Barbers tab.
// Each takes the data and callbacks, and does not know which barber it edits.
import { fill, h } from '../dom.js';
import { longDate, todayStr } from '../format.js';
import { busy, confirmButton, field, toast } from './ui.js';

const toMin = (v) => { const [hh, mm] = v.split(':').map(Number); return hh * 60 + mm; };
const toVal = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const ORDER = [1, 2, 3, 4, 5, 6, 0];
const DAY_NAME = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** hours: [{weekday,start_min,end_min}]. onSave(rows) saves; throw to show the message. */
export function hoursEditor({ hours, onSave }) {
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
      try { await onSave(out); toast('Hours saved', 'good'); } catch (err) { error.textContent = err.message; error.hidden = false; }
    });
  });

  return h('div', { class: 'form-card' },
    h('p', { class: 'muted' }, 'Customers can only book inside these hours. A day with no hours shows as closed.'),
    rowsBox, copyMon, error, save);
}

/** list: [{id,date,reason}]. onAdd(date, reason) resolves {open_bookings_that_day}; onRemove(id); reload() redraws after a change. */
export function timeOffEditor({ list, onAdd, onRemove, reload }) {
  const date = h('input', { type: 'date', min: todayStr(), required: true });
  const reason = h('input', { type: 'text', maxlength: '100', placeholder: 'Optional' });
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const add = h('button', { class: 'btn', type: 'submit' }, 'Close this day');
  const form = h('form', { class: 'form-card', novalidate: true },
    h('p', { class: 'muted' }, 'A day off stops new bookings for that day. Bookings already made are not cancelled: move or cancel them from the Day tab.'),
    h('div', { class: 'two' }, field(`to-date-${Math.random().toString(36).slice(2, 7)}`, 'Date', date), field(`to-reason-${Math.random().toString(36).slice(2, 7)}`, 'Reason', reason)),
    error, add);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.hidden = true;
    if (!date.value) { error.textContent = 'Pick a date.'; error.hidden = false; return; }
    await busy(add, 'Saving', async () => {
      try {
        const res = await onAdd(date.value, reason.value.trim());
        const open = Number(res.open_bookings_that_day || 0);
        toast(open ? `Day closed. ${open} booking${open === 1 ? '' : 's'} that day still need moving or cancelling.` : 'Day closed', open ? '' : 'good');
        await reload();
      } catch (err) { error.textContent = err.message; error.hidden = false; }
    });
  });
  return h('div', { class: 'panel' }, form,
    h('h3', { class: 'sub-title' }, 'Days off'),
    list.length
      ? h('ul', { class: 'entries' }, list.map((t) => h('li', { class: 'entry' },
        h('div', { class: 'entry-time' }, h('b', null, longDate(t.date))),
        h('div', { class: 'entry-main muted' }, t.reason || 'No reason given'),
        confirmButton({ label: 'Remove', confirmLabel: 'Tap again to remove', onConfirm: async () => {
          try { await onRemove(t.id); toast('Day reopened', 'good'); await reload(); } catch (err) { toast(err.message, 'bad'); }
        } }))))
      : h('div', { class: 'empty' }, 'No days off coming up.'));
}
