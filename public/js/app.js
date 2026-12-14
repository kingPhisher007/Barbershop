// App shell and router. One page, real URLs (History API); the server falls back to index.html for any non-API path.
import { api } from './api.js';
import { fill, h } from './dom.js';
import { hoursLines } from './format.js';
import { installBox } from './pwa.js';
import { barberView } from './views/barber.js';
import { bookView } from './views/book.js';
import { bookingsView } from './views/bookings.js';
import { homeView } from './views/home.js';
import { statusView } from './views/status.js';

const app = document.getElementById('app');
const state = { shop: null, hours: null, hoursBox: null, main: null, nav: null, cleanup: null, seq: 0 };

const routes = [
  [/^\/$/, homeView],
  [/^\/book\/?$/, bookView],
  [/^\/barber\/(\d+)\/?$/, barberView],
  [/^\/b\/([A-Za-z0-9_-]+)\/?$/, statusView],
  [/^\/bookings\/?$/, bookingsView],
];

export function navigate(url) {
  history.pushState({}, '', url);
  route({ moved: true });
}

function setTitle(part) {
  const name = state.shop?.name || 'Barber shop';
  document.title = part ? `${part} | ${name}` : `${name}: skip the queue, keep the cut`;
}

function buildShell() {
  const shop = state.shop;
  const link = (href, text, extra = {}) => h('a', { href, ...extra }, text);
  state.nav = h('nav', { class: 'site-nav', 'aria-label': 'Main' },
    link('/#barbers', 'Barbers'),
    link('/#how', 'How it works'),
    link('/#services', 'Services'),
    link('/bookings', 'My bookings', { 'data-nav': '/bookings' }),
    link('/book', 'Book now', { class: 'btn btn-small' }));
  state.main = h('main', { id: 'main', tabindex: '-1' });

  state.hoursBox = h('div', null);
  drawHours();

  fill(app,
    h('div', { class: 'pole' }),
    h('header', { class: 'wrap site-header' },
      h('a', { href: '/', class: 'brand' }, shop.name),
      state.nav),
    state.main,
    h('footer', { class: 'site-footer', id: 'contact' },
      h('div', { class: 'wrap footer-grid' },
        h('div', null, h('div', { class: 'brand' }, shop.name), h('p', null, 'Sharp cuts, no waiting. Book your barber and walk in on time.')),
        h('div', null, h('h3', null, 'Hours'), state.hoursBox),
        h('div', null, h('h3', null, 'Visit'), h('p', null, shop.address || 'Ask in the shop')),
        h('div', null, h('h3', null, 'Contact'), shop.phone ? h('a', { href: `tel:${shop.phone}` }, shop.phone) : h('p', null, 'Ask in the shop'), installBox('app'))),
      h('div', { class: 'wrap legal' }, `© ${new Date().getFullYear()} ${shop.name}`)));
}

// Opening hours come from the barbers' own hours and arrive after the page is already showing.
function drawHours() {
  if (!state.hoursBox) return;
  if (state.hours === null) fill(state.hoursBox, h('div', null, 'Loading'));
  else if (!state.hours.length) fill(state.hoursBox, h('div', null, 'Ask in the shop'));
  else fill(state.hoursBox, state.hours.map((l) => h('div', { class: 'hours-row' }, h('span', null, l.days), h('span', null, l.text))));
}

function markNav(path) {
  for (const a of state.nav.querySelectorAll('a[data-nav]')) {
    if (a.dataset.nav === path) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

async function route({ moved = false } = {}) {
  const seq = ++state.seq;
  state.cleanup?.();
  state.cleanup = null;
  const { pathname, search, hash } = location;
  markNav(pathname);
  fill(state.main, h('div', { class: 'wrap loading' }, 'Loading'));
  const root = h('div', null);
  const match = routes.map(([re, view]) => [re.exec(pathname), view]).find(([m]) => m);
  try {
    if (!match) {
      setTitle('Page not found');
      fill(root, h('div', { class: 'wrap fatal' }, h('h1', null, 'Page not found'), h('p', null, 'That page does not exist.'), h('a', { class: 'btn', href: '/' }, 'Back to the shop')));
    } else {
      const cleanup = await match[1](root, {
        shop: state.shop,
        params: match[0].slice(1),
        query: new URLSearchParams(search),
        setTitle,
        navigate,
      });
      if (seq !== state.seq) { cleanup?.(); return; }
      state.cleanup = cleanup || null;
    }
  } catch (e) {
    if (seq !== state.seq) return;
    setTitle('Something went wrong');
    fill(root, h('div', { class: 'wrap fatal' },
      h('h1', null, 'Something went wrong'),
      h('p', null, e.message || 'Please try again.'),
      h('button', { class: 'btn', onClick: () => route() }, 'Try again')));
  }
  if (seq !== state.seq) return;
  fill(state.main, root);
  const target = hash && document.getElementById(hash.slice(1));
  if (target) target.scrollIntoView();
  else window.scrollTo(0, 0);
  if (moved) state.main.focus({ preventScroll: true });
}

document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest?.('a[href]');
  if (!a || a.target || a.hasAttribute('download')) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')) return;
  e.preventDefault();
  navigate(url.pathname + url.search + url.hash);
});
window.addEventListener('popstate', () => route());

async function boot() {
  let barbers;
  try {
    // Both are needed to draw anything; ask for them together rather than one after the other.
    [state.shop, { barbers }] = await Promise.all([api.shop(), api.barbers()]);
  } catch (e) {
    fill(app,
      h('div', { class: 'pole' }),
      h('div', { class: 'wrap fatal' },
        h('h1', null, 'Shop unavailable'),
        h('p', null, e.message || 'Cannot reach the shop right now.'),
        h('button', { class: 'btn', onClick: () => location.reload() }, 'Try again')));
    return;
  }
  setTitle();
  buildShell();
  route();
  Promise.all(barbers.filter((b) => !b.is_walkin_chair).map((b) => api.barber(b.id).catch(() => null)))
    .then((details) => { state.hours = hoursLines(details.flatMap((d) => d?.hours ?? [])); })
    .catch(() => { state.hours = []; })
    .finally(drawHours);
}

boot();
