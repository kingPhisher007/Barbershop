// Staff app: login, role-based home, shell. Real URLs under /staff (the server serves staff.html for them).
import { ApiError, api } from '../api.js';
import { BASE, fill, h } from '../dom.js';
import { installBox } from '../pwa.js';
import { staff, setUnauthorizedHandler } from './api.js';
import { barberView } from './barber.js';
import { clerkView } from './clerk-desk.js';
import { attachIndicator } from './live.js';
import { busy, field, toast } from './ui.js';

const app = document.getElementById('app');
const state = { user: null, shop: null, main: null, userBox: null, cleanup: null, seq: 0 };

const homeFor = (user) => (user.role === 'barber' ? '/staff/barber' : '/staff/clerk');
const ROLE_LABEL = { barber: 'Barber', clerk: 'Clerk', admin: 'Admin' };

function go(url, { replace = false } = {}) {
  history[replace ? 'replaceState' : 'pushState']({}, '', BASE + url);
  route();
}

function setTitle(part) {
  document.title = `${part ? `${part} | ` : ''}${state.shop?.name || 'Barber shop'} staff`;
}

function buildShell() {
  const live = h('span', { class: 'live', 'data-state': 'connecting', hidden: true }, 'Connecting');
  attachIndicator(live);
  state.live = live;
  state.userBox = h('div', { class: 'user-box' });
  state.main = h('main', { id: 'main', tabindex: '-1' });
  fill(app,
    h('div', { class: 'pole' }),
    h('header', { class: 'wrap staff-header' },
      h('a', { class: 'brand', href: '/staff' }, state.shop.name, h('span', { class: 'staff-tag' }, 'Staff')),
      h('div', { class: 'header-right' }, live, state.userBox)),
    state.main);
  drawUser();
}

function drawUser() {
  const u = state.user;
  state.live.hidden = !u;
  fill(state.userBox, u && [
    h('span', { class: 'who' }, h('b', null, u.name), ` ${ROLE_LABEL[u.role] || u.role}`),
    h('a', { href: '/staff/account', class: 'link' }, 'Account'),
    h('button', { class: 'link', type: 'button', onClick: signOut }, 'Sign out'),
  ]);
}

async function signOut() {
  try { await staff.logout(); } catch { /* cookie may already be gone */ }
  state.user = null;
  drawUser();
  go('/staff/login', { replace: true });
}

// ---------- screens ----------
function loginView(root) {
  setTitle('Sign in');
  const login = h('input', { type: 'text', autocomplete: 'username', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'next', required: true });
  const password = h('input', { type: 'password', autocomplete: 'current-password', enterkeyhint: 'go', required: true });
  const show = h('button', { class: 'reveal', type: 'button', 'aria-pressed': 'false', 'aria-label': 'Show password' }, 'Show');
  show.addEventListener('click', () => {
    const on = password.type === 'password';
    password.type = on ? 'text' : 'password';
    show.textContent = on ? 'Hide' : 'Show';
    show.setAttribute('aria-pressed', String(on));
    password.focus();
  });
  password.id = 'password';
  login.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); password.focus(); } });
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const submit = h('button', { class: 'btn btn-block', type: 'submit' }, 'Sign in');
  const expired = new URLSearchParams(location.search).has('expired');
  const form = h('form', { class: 'login-card', novalidate: true },
    h('h1', null, 'Staff sign in'),
    h('p', { class: 'muted login-shop' }, state.shop.name),
    expired && h('p', { class: 'muted' }, 'You were signed out. Sign in again to carry on.'),
    field('login', 'Login', login),
    h('div', { class: 'field' }, h('label', { for: 'password' }, 'Password'), h('div', { class: 'with-reveal' }, password, show), h('div', { class: 'error', id: 'password-err' })),
    error, submit);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.hidden = true;
    if (!login.value.trim() || !password.value) { error.textContent = 'Enter your login and password.'; error.hidden = false; return; }
    await busy(submit, 'Signing in', async () => {
      try {
        state.user = (await staff.login(login.value.trim(), password.value)).user;
        drawUser();
        go(homeFor(state.user), { replace: true });
      } catch (err) {
        error.textContent = err.status === 401 ? 'Wrong login or password.'
          : err.status === 429 ? 'Too many tries. Wait a few minutes and try again.' : err.message;
        error.hidden = false;
        password.value = '';
        password.focus();
      }
    });
  });
  fill(root, h('div', { class: 'wrap page narrow' }, form));
  login.focus();
}

function accountView(root) {
  setTitle('Account');
  const current = h('input', { type: 'password', autocomplete: 'current-password' });
  const next = h('input', { type: 'password', autocomplete: 'new-password' });
  const again = h('input', { type: 'password', autocomplete: 'new-password' });
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const submit = h('button', { class: 'btn btn-block', type: 'submit' }, 'Change password');
  const form = h('form', { class: 'login-card', novalidate: true },
    h('h1', null, 'Change password'),
    h('p', { class: 'muted' }, `Signed in as ${state.user.login}. Other devices will be signed out.`),
    field('current', 'Current password', current),
    field('new', 'New password', next, { hint: 'At least 10 characters.' }),
    field('again', 'New password again', again),
    error, submit);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.hidden = true;
    const fail = (m) => { error.textContent = m; error.hidden = false; };
    if (next.value.length < 10) return fail('The new password needs at least 10 characters.');
    if (next.value !== again.value) return fail('The two new passwords do not match.');
    await busy(submit, 'Saving', async () => {
      try {
        await staff.changePassword(current.value, next.value);
        form.reset();
        toast('Password changed', 'good');
      } catch (err) {
        fail(err.code === 'wrong_password' ? 'The current password is wrong.' : err.message);
      }
    });
  });
  fill(root, h('div', { class: 'wrap page narrow' }, h('a', { class: 'crumb', href: homeFor(state.user) }, 'Back'), installBox('shop desk'), form));
}

// ---------- router ----------
const ROUTES = {
  '/staff/login': { view: loginView, anon: true },
  '/staff/account': { view: accountView },
  '/staff/barber': { view: barberView, roles: ['barber'] },
  '/staff/clerk': { view: clerkView, roles: ['clerk', 'admin'] },
  '/staff/admin': { view: (root, ctx) => clerkView(root, { ...ctx, tab: 'admin' }), roles: ['admin'] },
};

async function route() {
  const seq = ++state.seq;
  state.cleanup?.();
  state.cleanup = null;
  const path = location.pathname.slice(BASE.length).replace(/\/+$/, '') || '/staff';
  if (path === '/staff') return go(state.user ? homeFor(state.user) : '/staff/login', { replace: true });
  const def = ROUTES[path];
  if (!def) {
    setTitle('Not found');
    fill(state.main, h('div', { class: 'wrap fatal' }, h('h1', null, 'Page not found'), h('a', { class: 'btn', href: '/staff' }, 'Back')));
    return;
  }
  if (!state.user && !def.anon) return go('/staff/login', { replace: true });
  if (state.user && def.anon) return go(homeFor(state.user), { replace: true });
  if (def.roles && !def.roles.includes(state.user.role)) return go(homeFor(state.user), { replace: true });

  const root = h('div', null);
  try {
    const cleanup = await def.view(root, { user: state.user, setTitle, shop: state.shop });
    if (seq !== state.seq) { cleanup?.(); return; }
    state.cleanup = cleanup || null;
  } catch (e) {
    if (seq !== state.seq) return;
    if (e instanceof ApiError && e.status === 401) return; // the unauthorized handler is already redirecting
    fill(root, h('div', { class: 'wrap fatal' },
      h('h1', null, 'Something went wrong'),
      h('p', null, e.message || 'Please try again.'),
      h('button', { class: 'btn', onClick: () => route() }, 'Try again')));
  }
  if (seq !== state.seq) return;
  fill(state.main, root);
  window.scrollTo(0, 0);
}

document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest?.('a[href]');
  if (!a || a.target) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith(`${BASE}/staff`)) return;
  e.preventDefault();
  go(url.pathname.slice(BASE.length) + url.search);
});
window.addEventListener('popstate', route);

setUnauthorizedHandler(() => {
  if (!state.user) return;
  state.user = null;
  drawUser();
  go('/staff/login?expired=1', { replace: true });
});

async function boot() {
  try {
    state.shop = await api.shop();
    try { state.user = (await staff.me()).user; } catch (e) { if (!(e instanceof ApiError && e.status === 401)) throw e; }
  } catch (e) {
    fill(app, h('div', { class: 'pole' }), h('div', { class: 'wrap fatal' },
      h('h1', null, 'Unavailable'), h('p', null, e.message || 'Cannot reach the server.'),
      h('button', { class: 'btn', onClick: () => location.reload() }, 'Try again')));
    return;
  }
  buildShell();
  route();
}

boot();
