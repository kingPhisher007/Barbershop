// Clerk desk: Admin tab (admin only). Account on/off, what each barber may edit, and how new requests are handled.
import { fill, h } from '../dom.js';
import { staff } from './api.js';
import { confirmButton, field, toast } from './ui.js';

const ROLE = { barber: 'Barber', clerk: 'Clerk', admin: 'Admin' };
const FLAGS = [['can_edit_profile', 'profile', 'Can edit profile'], ['can_edit_portfolio', 'portfolio', 'Can edit photos'], ['can_edit_hours', 'hours', 'Can edit hours and time off']];

export async function adminPanel(root, { user, backupDue }) {
  const modeBox = h('div', null);
  const staffBox = h('div', { class: 'staff-list' });
  const backupBox = h('div', null);

  async function drawMode() {
    const { settings } = await staff.settings();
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

  async function drawStaff() {
    const { staff: all } = await staff.adminStaff();
    fill(staffBox, all.map((s) => h('div', { class: `staff-row${s.active ? '' : ' dim'}` },
      h('div', { class: 'staff-main' },
        h('b', null, s.name), h('span', { class: 'muted' }, ` ${ROLE[s.role] || s.role}${s.active ? '' : ', switched off'}`),
        s.barber && barberFlags(s)),
      s.id === user.id ? h('span', { class: 'muted' }, 'This is you')
        : confirmButton({
          label: s.active ? 'Switch account off' : 'Switch account on', confirmLabel: s.active ? 'Tap again to switch off' : 'Tap again to switch on',
          onConfirm: async () => {
            try { await staff.setStaffActive(s.id, !s.active); toast(`${s.name}'s account is ${s.active ? 'off' : 'on'}`, 'good'); await drawStaff(); } catch (e) { toast(e.message, 'bad'); }
          },
        }))));
  }

  fill(root, h('div', { class: 'panel' },
    h('section', null, h('h2', { class: 'sec-title' }, 'Admin'), modeBox),
    h('section', null, h('h3', { class: 'sub-title' }, 'Backup and restore'), backupBox),
    h('section', null, h('h3', { class: 'sub-title' }, 'Accounts and what barbers may do'),
      h('p', { class: 'muted' }, 'Switching an account off signs that person out straight away.'), staffBox)));
  await Promise.all([drawMode(), drawStaff(), drawBackup()]);
  return { refresh: drawStaff };
}
