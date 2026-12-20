// The site owner's screen: add a shop, hand over its first login, switch shops on and off.
import { ApiError } from './api.js';
import { fill, h } from './dom.js';
import { confirmButton, copyText, field, simpleForm, toast } from './staff/ui.js';

const app = document.getElementById('app');

async function call(method, path, body) {
  let res;
  try {
    res = await fetch(`/owner/api${path}`, {
      method, credentials: 'same-origin', headers: { 'x-requested-with': 'barber-app', ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body),
    });
  } catch { throw new ApiError(0, 'network', 'Cannot reach the server. Check the connection and try again.'); }
  const data = await res.json().catch(() => null);
  if (res.ok) return data;
  if (res.status === 401 && path !== '/login') loginView();
  throw new ApiError(res.status, data?.error?.code || 'error', data?.error?.message || 'Something went wrong. Please try again.', data?.error?.field);
}

const page = (...kids) => fill(app, h('div', { class: 'pole' }), h('main', { class: 'wrap page' }, ...kids));
const input = (attrs) => h('input', { type: 'text', autocomplete: 'off', ...attrs });
const slugFrom = (name) => name.toLowerCase().normalize('NFD').replace(/[^a-z0-9\s-]/g, '').trim().replace(/[\s-]+/g, '-').slice(0, 40).replace(/-$/, '');

function loginView() {
  const password = h('input', { type: 'password', autocomplete: 'current-password' });
  page(h('div', { class: 'narrow' }, simpleForm({
    cls: 'login-card', label: 'Sign in', busyLabel: 'Signing in', fields: { password: 'owner-password' },
    body: [h('h1', null, 'Shops'), field('owner-password', 'Owner password', password)],
    onSubmit: async () => { await call('POST', '/login', { password: password.value }); await shopsView(); },
  })));
  password.focus();
}

/** What to send a new shop. Shown once: the password is not stored anywhere readable. */
function handover(shopName, shop, admin) {
  const text = `${shopName} is ready.\n\nSet up your shop: ${shop.staff_link}\nLogin: ${admin.login}\nPassword: ${admin.password}\nPlease change the password under Account after you sign in.\n\nYour customers book here: ${shop.link}`;
  return h('div', { class: 'form-card handover' },
    h('b', null, 'Send this to the shop now. The password is shown only once.'),
    h('pre', { class: 'secret', style: 'white-space: pre-wrap; margin: 0' }, text),
    h('button', { class: 'btn btn-small', type: 'button', onClick: () => copyText(text) }, 'Copy message'));
}

async function shopsView() {
  const notice = h('div', null);
  const list = h('div', { class: 'staff-list' });
  const addBox = h('div', null);
  const smsBox = h('div', null);

  function drawAdd() {
    const f = {
      name: input({ maxlength: '80', placeholder: 'Kojo Cuts' }), slug: input({ maxlength: '40', autocapitalize: 'none', spellcheck: 'false', placeholder: 'kojo-cuts' }),
      phone: input({ type: 'tel', placeholder: '024 123 4567' }), address: input({ maxlength: '200' }),
      admin_name: input({ maxlength: '60' }), admin_login: input({ maxlength: '32', autocapitalize: 'none', spellcheck: 'false', value: 'admin' }),
    };
    let typed = false;
    f.slug.addEventListener('input', () => { typed = f.slug.value !== ''; });
    f.name.addEventListener('input', () => { if (!typed) f.slug.value = slugFrom(f.name.value); });
    fill(addBox, simpleForm({
      label: 'Add shop', busyLabel: 'Adding', fields: Object.fromEntries(Object.keys(f).map((k) => [k, `shop-${k}`])),
      body: [
        h('div', { class: 'two' }, field('shop-name', 'Shop name', f.name), field('shop-slug', 'Link name', f.slug, { hint: `${location.origin}/link-name/. It cannot be changed later.` })),
        h('div', { class: 'two' }, field('shop-phone', 'Shop phone (optional)', f.phone), field('shop-address', 'Address (optional)', f.address)),
        h('div', { class: 'two' }, field('shop-admin_name', 'Who runs the shop', f.admin_name), field('shop-admin_login', 'Their login', f.admin_login))],
      onSubmit: async () => {
        const body = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value.trim()]));
        const made = await call('POST', '/shops', body);
        fill(notice, handover(body.name, made.shop, made.admin));
        notice.scrollIntoView({ block: 'center' });
        drawAdd();
        await load();
      },
    }));
  }

  function shopRow(s) {
    const facts = [`${s.barbers} barber${s.barbers === 1 ? '' : 's'}`, `${s.bookings_30d} booking${s.bookings_30d === 1 ? '' : 's'} in 30 days`];
    if (s.failed_messages_7d) facts.push(`${s.failed_messages_7d} texts failed this week`);
    return h('div', { class: `staff-row${s.active ? '' : ' dim'}` },
      h('div', { class: 'staff-main' },
        h('div', null, h('b', null, s.name), h('span', { class: 'muted' }, s.active ? '' : ' switched off')),
        h('div', { class: 'contact' }, h('a', { href: s.link, target: '_blank', rel: 'noopener' }, s.link), s.phone && h('a', { href: `tel:${s.phone}` }, s.phone)),
        h('div', { class: 'muted' }, facts.join(', '))),
      h('div', { class: 'row-actions' },
        h('a', { class: 'btn btn-ghost btn-small', href: `/owner/api/shops/${s.id}/backup`, download: '' }, 'Backup'),
        s.admins.map((login) => confirmButton({ label: `New password for ${login}`, confirmLabel: 'Tap again: the old one stops working', onConfirm: async () => {
          try {
            const { admin } = await call('POST', `/shops/${s.id}/reset-admin`, { login });
            fill(notice, handover(s.name, s, admin));
            notice.scrollIntoView({ block: 'center' });
          } catch (e) { toast(e.message, 'bad'); }
        } })),
        confirmButton({ label: s.active ? 'Switch off' : 'Switch on', confirmLabel: s.active ? 'Tap again: customers cannot book' : 'Tap again to switch on', onConfirm: async () => {
          try { await call('PUT', `/shops/${s.id}`, { active: !s.active }); await load(); } catch (e) { toast(e.message, 'bad'); }
        } })));
  }

  function drawSms(messages) {
    const phone = input({ type: 'tel', placeholder: '024 123 4567' });
    fill(smsBox, messages.on
      ? simpleForm({ label: 'Send a test text', busyLabel: 'Sending', fields: { phone: 'sms-phone' },
        body: [h('p', { class: 'muted' }, `Texts are on (${messages.provider}).`), field('sms-phone', 'Your phone', phone)],
        onSubmit: async () => {
          const { result } = await call('POST', '/test-message', { phone: phone.value.trim() });
          if (result.status !== 'sent') throw new Error(`Not sent: ${result.error || 'unknown reason'}`);
          toast('Handed to the SMS service. Check your phone.', 'good');
        } })
      : h('div', { class: 'empty' }, 'Texts are off, so customers follow their booking on its page. To switch them on, add the Hubtel settings on the server.'));
  }

  async function load() {
    const { shops, messages } = await call('GET', '/shops');
    fill(list, shops.length ? shops.map(shopRow) : h('div', { class: 'empty' }, 'No shops yet. Add the first one below.'));
    drawSms(messages);
  }

  await load();
  drawAdd();
  page(h('div', { class: 'day-nav' }, h('h1', { class: 'sec-title' }, 'Shops'),
    h('button', { class: 'btn btn-ghost btn-small', type: 'button', onClick: async () => { await call('POST', '/logout', {}).catch(() => {}); loginView(); } }, 'Sign out')),
  h('div', { class: 'panel' }, h('section', null, notice, list), h('section', null, h('h2', { class: 'sub-title' }, 'Add a shop'), addBox), h('section', null, h('h2', { class: 'sub-title' }, 'Text messages'), smsBox)));
}

shopsView().catch((e) => { if (e.status !== 401) { loginView(); toast(e.message, 'bad'); } });
