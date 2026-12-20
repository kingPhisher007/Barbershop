// Clerk desk: Admin tab (admin only). Shop details, services and prices, accounts, how requests are handled, backups.
import { BASE, fill, h } from '../dom.js';
import { staff } from './api.js';
import { confirmButton, copyText, field, simpleForm, suggestPassword, toast } from './ui.js';

const ROLE = { barber: 'Barber', clerk: 'Clerk', admin: 'Admin' };
const FLAGS = [['can_edit_profile', 'profile', 'Can edit profile'], ['can_edit_portfolio', 'portfolio', 'Can edit photos'], ['can_edit_hours', 'hours', 'Can edit hours and time off']];

const KIND = [['avg', 'Same as the barber\'s average cut'], ['avg_plus', 'Average cut plus extra minutes'], ['fixed', 'Always the same minutes']];
const input = (attrs) => h('input', { type: 'text', autocomplete: 'off', ...attrs });
/** '50', '50.5' or 'GH₵ 50.00' -> pesewas; null when it is not a price. */
const pesewas = (text) => { const m = /^(?:GH₵|GHS)?\s*(\d+(?:\.\d{1,2})?)$/i.exec(String(text).trim().replace(/,/g, '')); return m ? Math.round(Number(m[1]) * 100) : null; };

export async function adminPanel(root, { user, backupDue, openTab }) {
  const setupBox = h('div', null);
  const shopBox = h('div', null);
  const serviceBox = h('div', { class: 'staff-list' });
  const addServiceBox = h('div', null);
  const addStaffBox = h('div', null);
  const modeBox = h('div', null);
  const staffBox = h('div', { class: 'staff-list' });
  const backupBox = h('div', null);

  // ---------- what is still missing before customers can book ----------
  async function drawSetup() {
    const [{ barbers }, { services }] = await Promise.all([staff.clerkBarbers(), staff.services()]);
    const bookable = barbers.filter((b) => !b.is_walkin_chair);
    const steps = [
      [services.some((s) => s.active), 'Add your services and prices', () => addServiceBox.scrollIntoView({ block: 'center' })],
      [bookable.length > 0, 'Add each barber', () => addStaffBox.scrollIntoView({ block: 'center' })],
      [bookable.some((b) => b.hours.length), 'Set working hours for your barbers (Barbers tab)', () => openTab('barbers')],
    ];
    const left = steps.filter(([ok]) => !ok).length;
    fill(setupBox, left > 0 && h('div', { class: 'form-card handover' },
      h('b', null, 'Finish these and customers can book'),
      h('ul', { class: 'todo' }, steps.map(([ok, text, open]) => h('li', { class: ok ? 'done' : '' }, ok ? `Done: ${text}` : text,
        !ok && h('button', { class: 'btn btn-ghost btn-small', type: 'button', onClick: open }, 'Open'))))));
  }

  function drawShop(settings) {
    const link = `${location.origin}${BASE}/`;
    const f = {
      shop_name: input({ value: settings.shop_name ?? '', maxlength: '80' }),
      address: input({ value: settings.address ?? '', maxlength: '200' }),
      phone: input({ type: 'tel', value: settings.phone ?? '', placeholder: '024 123 4567' }),
      alert_phone: input({ type: 'tel', value: settings.alert_phone ?? '', placeholder: '024 123 4567' }),
      booking_window_days: input({ type: 'number', inputmode: 'numeric', min: '1', max: '60', value: settings.booking_window_days ?? 30 }),
      arrive_early_min: input({ type: 'number', inputmode: 'numeric', min: '0', max: '60', value: settings.arrive_early_min ?? 5 }),
    };
    fill(shopBox, simpleForm({
      label: 'Save shop details',
      fields: Object.fromEntries(Object.keys(f).map((k) => [k, `set-${k}`])),
      body: [
        h('div', null, h('div', { class: 'muted' }, 'Your booking link. Share it with customers.'), h('div', { class: 'secret' }, link),
          h('button', { class: 'btn btn-ghost btn-small', type: 'button', onClick: () => copyText(link) }, 'Copy link')),
        field('set-shop_name', 'Shop name', f.shop_name),
        field('set-address', 'Address', f.address, { hint: 'Shown to customers. Add a landmark if that helps.' }),
        h('div', { class: 'two' },
          field('set-phone', 'Shop phone', f.phone, { hint: 'Shown to customers.' }),
          field('set-alert_phone', 'Phone for new requests', f.alert_phone, { hint: 'Gets a text for each new booking request, once texts are on. Not shown to customers.' })),
        h('div', { class: 'two' },
          field('set-booking_window_days', 'Days ahead customers can book', f.booking_window_days),
          field('set-arrive_early_min', 'Minutes early to arrive', f.arrive_early_min)),
      ],
      onSubmit: async () => {
        await staff.saveSettings({
          shop_name: f.shop_name.value.trim(), address: f.address.value.trim(), phone: f.phone.value.trim() || null, alert_phone: f.alert_phone.value.trim() || null,
          booking_window_days: Number(f.booking_window_days.value), arrive_early_min: Number(f.arrive_early_min.value),
        });
        toast('Shop details saved', 'good');
      },
    }));
  }

  // ---------- services ----------
  function serviceForm(s, done) {
    const id = `svc-${s?.id ?? 'new'}`;
    const name = input({ value: s?.name ?? '', maxlength: '60', placeholder: 'Haircut' });
    const price = input({ inputmode: 'decimal', value: s ? (s.price_pesewas / 100).toFixed(2) : '', placeholder: '50' });
    const kind = h('select', null, KIND.map(([v, label]) => h('option', { value: v, selected: v === (s?.kind ?? 'avg') }, label)));
    const minutes = input({ type: 'number', inputmode: 'numeric', min: '0', max: '240', value: s?.minutes ?? 0 });
    const minutesField = field(`${id}-minutes`, 'Minutes', minutes);
    const sync = () => { minutesField.hidden = kind.value === 'avg'; };
    kind.addEventListener('change', sync);
    sync();
    return simpleForm({
      cls: s ? 'inline-form' : 'form-card', label: s ? 'Save' : 'Add service',
      fields: { name: `${id}-name`, price_pesewas: `${id}-price`, minutes: `${id}-minutes` },
      body: [
        h('div', { class: 'two' }, field(`${id}-name`, 'Service', name), field(`${id}-price`, 'Price (GH₵)', price)),
        h('div', { class: 'two' }, field(`${id}-kind`, 'How long it takes', kind), minutesField)],
      onSubmit: async () => {
        const amount = pesewas(price.value);
        if (amount === null) throw Object.assign(new Error('Enter the price, for example 50.'), { field: 'price_pesewas' });
        const body = { name: name.value.trim(), price_pesewas: amount, kind: kind.value, minutes: kind.value === 'avg' ? 0 : Number(minutes.value) };
        await (s ? staff.saveService(s.id, body) : staff.addService(body));
        toast(`${body.name} saved`, 'good');
        await done();
      },
    });
  }

  async function drawServices() {
    const { services } = await staff.services();
    const length = (s) => (s.kind === 'avg' ? 'average cut' : s.kind === 'avg_plus' ? `average cut + ${s.minutes} min` : `${s.minutes} min`);
    fill(serviceBox, services.length ? services.map((s) => {
      const slot = h('div', { class: 'inline-slot' });
      return h('div', { class: `staff-row${s.active ? '' : ' dim'}` },
        h('div', { class: 'staff-main' }, h('b', null, s.name), h('span', { class: 'muted' }, `${s.price_label}, ${length(s)}${s.active ? '' : ', switched off'}`)),
        h('div', { class: 'row-actions' },
          h('button', { class: 'btn btn-ghost btn-small', type: 'button', onClick: () => (slot.firstChild ? fill(slot) : fill(slot, serviceForm(s, drawServices))) }, 'Edit'),
          h('button', { class: 'btn btn-ghost btn-small', type: 'button', onClick: async () => {
            try { await staff.saveService(s.id, { active: !s.active }); await Promise.all([drawServices(), drawSetup()]); } catch (e) { toast(e.message, 'bad'); }
          } }, s.active ? 'Switch off' : 'Switch on')),
        slot);
    }) : h('div', { class: 'empty' }, 'No services yet.'));
    fill(addServiceBox, serviceForm(null, async () => { await Promise.all([drawServices(), drawSetup()]); }));
  }

  async function drawMode() {
    const { settings } = await staff.settings();
    drawShop(settings);
    const mode = h('select', null,
      h('option', { value: 'clerk', selected: settings.booking_mode !== 'auto' }, 'The clerk confirms each request'),
      h('option', { value: 'auto', selected: settings.booking_mode === 'auto' }, 'Confirm at once (use when the clerk is away)'));
    mode.addEventListener('change', async () => {
      try { await staff.saveSettings({ booking_mode: mode.value }); toast(mode.value === 'auto' ? 'New bookings now confirm at once' : 'The clerk confirms new bookings', 'good'); } catch (e) { toast(e.message, 'bad'); }
    });
    fill(modeBox, h('div', { class: 'form-card' },
      field('booking-mode', 'New booking requests', mode, { hint: 'Requests already waiting are not touched when you switch.' })));
  }


  const when = (iso) => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  async function drawBackup() {
    const st = await staff.backupStatus();
    backupDue?.(st.due);
    const file = h('input', { type: 'file', accept: '.gz,.jsonl.gz,application/gzip', id: 'restore-file' });
    const download = h('a', { class: 'btn btn-small', href: '/api/admin/backup', download: '' }, 'Download a backup');
    download.addEventListener('click', () => setTimeout(() => drawBackup().catch(() => {}), 1500));
    const restore = confirmButton({
      label: 'Restore from this file', confirmLabel: 'Tap again: this replaces everything', cls: 'btn btn-ghost btn-small',
      onConfirm: async () => {
        const f = file.files[0];
        if (!f) { toast('Choose a backup file first', 'bad'); return; }
        try {
          const r = await staff.restoreBackup(f);
          toast(`Restored ${r.counts.bookings} bookings, ${r.counts.staff} staff and ${r.files} photos. Signing you in again.`, 'good');
          setTimeout(() => location.reload(), 1800);
        } catch (e) { toast(e.message, 'bad'); }
      },
    });
    fill(backupBox, h('div', { class: 'form-card' },
      h('p', { class: st.due ? 'backup-due' : 'muted' }, st.last_backup_at
        ? `Last backup downloaded ${when(st.last_backup_at)}.${st.due ? ` That is ${st.days_since} days ago. Download a new one.` : ''}`
        : 'No backup has been downloaded yet. Download one now and keep it somewhere safe.'),
      download,
      h('p', { class: 'muted hint' }, 'The file holds every booking, customer, account (with passwords locked), setting and photo. Keep it private.'),
      field('restore-file', 'Restore', file, { hint: 'Replaces everything in the app with what is in the file, including anything newer than the backup. You will be signed in again afterwards.' }),
      restore));
  }

  function barberFlags(s) {
    return h('div', { class: 'flags' }, FLAGS.map(([key, perm, label]) => {
      const box = h('input', { type: 'checkbox', checked: s.barber.permissions[perm] });
      box.addEventListener('change', async () => {
        box.disabled = true;
        try { await staff.setPermissions(s.barber.id, { [key]: box.checked }); toast(`${s.barber.display_name}: ${label.toLowerCase()} ${box.checked ? 'on' : 'off'}`, 'good'); } catch (e) { box.checked = !box.checked; toast(e.message, 'bad'); }
        box.disabled = false;
      });
      return h('label', { class: 'check' }, box, label);
    }));
  }

  function drawAddStaff() {
    const role = h('select', null, Object.entries(ROLE).map(([v, label]) => h('option', { value: v }, label)));
    const name = input({ maxlength: '60' });
    const login = input({ maxlength: '32', autocapitalize: 'none', spellcheck: 'false' });
    const phone = input({ type: 'tel', placeholder: 'Optional' });
    const password = input({ value: suggestPassword(), autocapitalize: 'none', spellcheck: 'false' });
    const phoneField = field('new-phone', 'Phone', phone, { hint: 'For a barber this shows on their profile and gets their booking texts.' });
    fill(addStaffBox, simpleForm({
      label: 'Add account', busyLabel: 'Adding', fields: { name: 'new-name', login: 'new-login', phone: 'new-phone', password: 'new-password' },
      body: [
        h('div', { class: 'two' }, field('new-role', 'Job', role, { hint: 'A clerk runs the desk. An admin can also change this page.' }), field('new-name', 'Name', name)),
        h('div', { class: 'two' }, field('new-login', 'Login', login, { hint: 'Small letters and digits, for example kojo.' }), phoneField),
        field('new-password', 'First password', password, { hint: 'Give this to them. They can change it under Account.' })],
      onSubmit: async () => {
        const body = { role: role.value, name: name.value.trim(), login: login.value.trim(), password: password.value };
        if (phone.value.trim()) body.phone = phone.value.trim();
        await staff.addStaff(body);
        toast(`${body.name} added`, 'good');
        fill(addedBox, h('div', { class: 'form-card handover' }, h('div', null, `${body.name} signs in at `, h('span', { class: 'secret' }, `${location.origin}${BASE}/staff/`)),
          h('div', null, 'Login ', h('span', { class: 'secret' }, body.login.toLowerCase())), h('div', null, 'Password ', h('span', { class: 'secret' }, body.password)),
          body.role === 'barber' && h('button', { class: 'btn btn-ghost btn-small', type: 'button', onClick: () => openTab('barbers') }, 'Set their working hours')));
        drawAddStaff();
        await Promise.all([drawStaff(), drawSetup()]);
      },
    }));
  }
  const addedBox = h('div', null);

  function editStaff(s) {
    const id = `st-${s.id}`;
    const name = input({ value: s.name, maxlength: '60' });
    const phone = input({ type: 'tel', value: s.phone ?? '' });
    const password = input({ placeholder: 'Leave empty to keep it', autocapitalize: 'none', spellcheck: 'false' });
    return simpleForm({
      cls: 'inline-form', label: 'Save', fields: { name: `${id}-name`, phone: `${id}-phone`, password: `${id}-password` },
      body: [h('div', { class: 'two' }, field(`${id}-name`, 'Name', name), field(`${id}-phone`, 'Phone', phone)),
        s.id !== user.id && field(`${id}-password`, 'New password', password, { hint: 'At least 10 characters. Signs them out everywhere.' })],
      onSubmit: async () => {
        const body = { name: name.value.trim(), phone: phone.value.trim() || null };
        if (password.value) body.password = password.value;
        await staff.saveStaff(s.id, body);
        toast(`${body.name} saved`, 'good');
        await drawStaff();
      },
    });
  }

  function walkinToggle(s) {
    const box = h('input', { type: 'checkbox', checked: s.barber.is_walkin_chair });
    box.addEventListener('change', async () => {
      box.disabled = true;
      try { await staff.setWalkinChair(s.barber.id, box.checked); toast(box.checked ? `${s.barber.display_name}'s chair is for walk-ins only` : `${s.barber.display_name} can be booked`, 'good'); await Promise.all([drawStaff(), drawSetup()]); } catch (e) { box.checked = !box.checked; toast(e.message, 'bad'); }
      box.disabled = false;
    });
    return h('label', { class: 'check' }, box, 'Walk-ins only, no bookings');
  }

  async function drawStaff() {
    const { staff: all } = await staff.adminStaff();
    fill(staffBox, all.map((s) => h('div', { class: `staff-row${s.active ? '' : ' dim'}` },
      h('div', { class: 'staff-main' },
        h('b', null, s.name), h('span', { class: 'muted' }, ` ${ROLE[s.role] || s.role}${s.active ? '' : ', switched off'}`),
        s.barber && barberFlags(s), s.barber && s.active && walkinToggle(s)),
      h('div', { class: 'row-actions' },
        h('button', { class: 'btn btn-ghost btn-small', type: 'button', onClick: (e) => { const slot = e.target.closest('.staff-row').querySelector('.inline-slot'); if (slot.firstChild) fill(slot); else fill(slot, editStaff(s)); } }, 'Edit'),
      s.id === user.id ? h('span', { class: 'muted' }, 'This is you')
        : confirmButton({
          label: s.active ? 'Switch account off' : 'Switch account on', confirmLabel: s.active ? 'Tap again to switch off' : 'Tap again to switch on',
          onConfirm: async () => {
            try {
              const { open_bookings: open } = await staff.setStaffActive(s.id, !s.active);
              if (open) toast(`${s.name}'s account is off. ${open} upcoming booking${open === 1 ? '' : 's'} still need moving or cancelling on the Day tab.`, 'bad');
              else toast(`${s.name}'s account is ${s.active ? 'off' : 'on'}`, 'good');
              await drawStaff(); } catch (e) { toast(e.message, 'bad'); }
          },
        })),
      h('div', { class: 'inline-slot' }))));
  }

  fill(root, h('div', { class: 'panel' },
    h('section', null, h('h2', { class: 'sec-title' }, 'Admin'), setupBox),
    h('section', null, h('h3', { class: 'sub-title' }, 'Shop details'), shopBox),
    h('section', null, h('h3', { class: 'sub-title' }, 'Services and prices'), serviceBox, h('h3', { class: 'sub-title' }, 'Add a service'), addServiceBox),
    h('section', null, h('h3', { class: 'sub-title' }, 'Booking requests'), modeBox),
    h('section', null, h('h3', { class: 'sub-title' }, 'Accounts and what barbers may do'),
      h('p', { class: 'muted' }, 'Switching an account off signs that person out straight away.'), staffBox,
      h('h3', { class: 'sub-title' }, 'Add an account'), addedBox, addStaffBox),
    h('section', null, h('h3', { class: 'sub-title' }, 'Backup and restore'), backupBox)));
  drawAddStaff();
  await Promise.all([drawSetup(), drawServices(), drawMode(), drawStaff(), drawBackup()]);
  return { refresh: drawSetup }; // the lists reload after their own saves, so an open edit form is never wiped
}
