// The clerk's desk: one live connection, tabs for Queue, Incoming, Day, Barbers, History (and Admin for the admin).
import { fill, h } from '../dom.js';
import { staff } from './api.js';
import { adminPanel } from './admin.js';
import { barbersPanel } from './clerk-barbers.js';
import { dayPanel, incomingPanel } from './clerk-bookings.js';
import { queuePanel } from './clerk.js';
import { historyPanel } from './history.js';
import { connectLive } from './live.js';
import { toast } from './ui.js';

const BASE_TABS = [['queue', 'Queue'], ['incoming', 'Incoming'], ['day', 'Day'], ['barbers', 'Barbers'], ['history', 'History']];

export async function clerkView(root, { user, setTitle, shop, tab: startTab }) {
  const tabs = user.role === 'admin' ? [...BASE_TABS, ['admin', 'Admin']] : BASE_TABS;
  let tab = tabs.some(([id]) => id === startTab) ? startTab : 'incoming';
  let incoming = 0;
  let backupDue = false;
  let panel = null;
  let seq = 0;
  const tabBar = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Sections' });
  const box = h('div', { class: 'panel-box' });
  const builders = { queue: queuePanel, incoming: incomingPanel, day: dayPanel, barbers: barbersPanel, history: historyPanel, admin: adminPanel };

  const setIncoming = (n) => { incoming = n; drawTabs(); title(); };
  const setBackupDue = (v) => { if (v !== backupDue) { backupDue = v; drawTabs(); } };
  function title() { setTitle(incoming ? `(${incoming}) Desk` : 'Desk'); }
  function drawTabs() {
    fill(tabBar, tabs.map(([id, label]) => h('button', {
      class: 'tab', type: 'button', role: 'tab', 'aria-selected': String(id === tab), onClick: () => openTab(id),
    }, label, id === 'admin' && backupDue && h('span', { class: 'dot', title: 'A new backup is due', 'aria-label': 'A new backup is due' }),
      id === 'incoming' && incoming > 0 && h('span', { class: 'count', 'aria-label': `${incoming} waiting` }, incoming))));
  }

  async function openTab(id) {
    const mine = ++seq;
    tab = id;
    drawTabs();
    const holder = h('div', null);
    fill(box, holder);
    try {
      const p = await builders[id](holder, { user, shop, openTab, setIncoming, backupDue: setBackupDue });
      if (mine === seq) panel = p || {};
    } catch (e) {
      if (mine !== seq) return;
      panel = null;
      fill(box, h('div', { class: 'empty' }, e.message, ' ', h('button', { class: 'more-days', type: 'button', onClick: () => openTab(id) }, 'Try again')));
    }
  }

  fill(root, h('div', { class: 'wrap page clerk' }, tabBar, box));
  title();
  staff.incoming().then((r) => setIncoming(r.incoming.length)).catch(() => {});
  if (user.role === 'admin') staff.backupStatus().then((st) => setBackupDue(st.due)).catch(() => {});
  await openTab(tab);

  let timer;
  const stop = connectLive((name) => {
    if (name === 'booking_requested') toast('New booking request', 'good');
    clearTimeout(timer); // many events can arrive together; refresh once
    timer = setTimeout(() => {
      staff.incoming().then((r) => setIncoming(r.incoming.length)).catch(() => {});
      panel?.refresh?.().catch(() => {});
    }, 150);
  }, { pollMs: 30000 });
  return () => { clearTimeout(timer); stop(); };
}
