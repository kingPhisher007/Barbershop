// Clerk desk: Barbers tab. The clerk sets each barber's cut time, buffer, hours and days off.
import { fill, h } from '../dom.js';
import { staff } from './api.js';
import { hoursEditor, timeOffEditor } from './schedule-editors.js';
import { busy, field, toast } from './ui.js';

export async function barbersPanel(root) {
  let openId = null;
  const list = h('div', { class: 'barber-list' });

  function settingsForm(b) {
    const avg = h('input', { type: 'number', value: b.avg_cut_min, min: '10', max: '120', inputmode: 'numeric' });
    const buf = h('input', { type: 'number', value: b.buffer_min, min: '0', max: '30', inputmode: 'numeric' });
    const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
    const save = h('button', { class: 'btn', type: 'submit' }, 'Save');
    const form = h('form', { class: 'form-card', novalidate: true },
      h('div', { class: 'two' },
        field(`avg-${b.id}`, 'Average cut (minutes)', avg, { hint: 'Customers see times in steps of this plus the gap.' }),
        field(`buf-${b.id}`, 'Gap between customers (minutes)', buf, { hint: 'Time to clean up before the next person.' })),
      error, save);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.hidden = true;
      await busy(save, 'Saving', async () => {
        try {
          await staff.saveBarberSettings(b.id, { avg_cut_min: Number(avg.value), buffer_min: Number(buf.value) });
          toast(`${b.display_name}'s cut time saved`, 'good');
        } catch (err) { error.textContent = err.message; error.hidden = false; }
      });
    });
    return form;
  }

  function card(b) {
    const body = h('div', { class: 'barber-body' },
      h('h3', { class: 'sub-title' }, 'Cut time'), settingsForm(b),
      h('h3', { class: 'sub-title' }, 'Working hours'), hoursEditor({ hours: b.hours, onSave: (rows) => staff.saveBarberHours(b.id, rows) }),
      h('h3', { class: 'sub-title' }, 'Days off'),
      timeOffEditor({
        list: b.time_off, reload: load,
        onAdd: (date, reason) => staff.addBarberTimeOff(b.id, date, reason),
        onRemove: (id) => staff.removeBarberTimeOff(b.id, id),
      }));
    const d = h('details', { class: 'barber-card', open: b.id === openId },
      h('summary', null, h('b', null, b.display_name), h('span', { class: 'muted' }, `Average cut ${b.avg_cut_min} min, gap ${b.buffer_min} min`)),
      body);
    d.addEventListener('toggle', () => { if (d.open) openId = b.id; else if (openId === b.id) openId = null; });
    return d;
  }

  async function load() {
    const { barbers } = await staff.clerkBarbers();
    fill(list, barbers.length ? barbers.map(card) : h('div', { class: 'empty' }, 'No barbers are set up yet.'));
  }

  fill(root, h('div', { class: 'panel' }, h('section', null,
    h('h2', { class: 'sec-title' }, 'Barbers'),
    h('p', { class: 'muted' }, 'You control what customers can book: each barber\'s cut time, hours and days off. Barbers only see their own schedule.'),
    list)));
  await load();
  return { refresh: async () => {} }; // forms keep what is being typed; they reload after their own saves
}
