// Clerk desk: History tab. Who changed what, newest first.
import { fill, h } from '../dom.js';
import { staff } from './api.js';

function when(iso) {
  const d = new Date(iso);
  const day = d.toISOString().slice(0, 10);
  const time = d.toISOString().slice(11, 16);
  return day === new Date().toISOString().slice(0, 10) ? `Today ${time}` : `${day} ${time}`;
}

export async function historyPanel(root) {
  const list = h('ul', { class: 'history' });
  async function load() {
    const { history } = await staff.history();
    fill(list, history.length
      ? history.map((x) => h('li', null, h('time', { datetime: x.at }, when(x.at)), h('span', null, x.summary)))
      : h('div', { class: 'empty' }, 'Nothing has happened yet. Every change shows up here.'));
  }
  fill(root, h('div', { class: 'panel' }, h('section', null,
    h('h2', { class: 'sec-title' }, 'History', h('small', null, 'last 200 changes')), list)));
  await load();
  return { refresh: load };
}
