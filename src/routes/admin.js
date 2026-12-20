import bcrypt from 'bcryptjs';
import express, { Router } from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { withTx } from '../db.js';
import { badRequest, conflict, notFound } from '../middleware/errors.js';
import * as V from '../middleware/validate.js';
import { actorOf, recordAudit } from '../services/audit.js';
import { backupLines, backupStatus, restoreBackup } from '../services/backup.js';
import { getAllSettings } from '../services/catalog.js';
import { MIN_PASSWORD_LENGTH } from './auth.js';
import { fmtPrice, initials, todayStr } from '../util/dates.js';

const ROLES = ['barber', 'clerk', 'admin'];
const SERVICE_KINDS = ['avg', 'avg_plus', 'fixed'];

// Settings an admin may change, with a validator each. Anything else is rejected.
const SETTING_RULES = {
  shop_name: (v) => V.str(v, 'shop_name', { min: 1, max: 80 }),
  address: (v) => V.str(v, 'address', { min: 0, max: 200, allowEmpty: true }),
  phone: (v) => V.optionalPhone(v, 'phone'),
  alert_phone: (v) => V.optionalPhone(v, 'alert_phone'), // gets a message for each new request
  booking_window_days: (v) => V.int(v, 'booking_window_days', { min: 1, max: 180 }),
  arrive_early_min: (v) => V.int(v, 'arrive_early_min', { min: 0, max: 60 }),
  booking_mode: (v) => V.oneOf(v, 'booking_mode', ['clerk', 'auto']),
};

const staffView = (s) => ({
  id: s.id, login: s.login, name: s.name, role: s.role, phone: s.phone, active: s.active,
  barber: s.barber_id
    ? {
        id: s.barber_id, display_name: s.display_name, is_walkin_chair: s.is_walkin_chair, avg_cut_min: s.avg_cut_min, active: s.barber_active,
        permissions: { profile: s.can_edit_profile, portfolio: s.can_edit_portfolio, hours: s.can_edit_hours },
      }
    : null,
});

const STAFF_SELECT = `
  SELECT s.id, s.login, s.name, s.role, s.phone, s.active,
         b.id AS barber_id, b.display_name, b.is_walkin_chair, b.avg_cut_min, b.active AS barber_active,
         b.can_edit_profile, b.can_edit_portfolio, b.can_edit_hours
    FROM staff s LEFT JOIN barbers b ON b.staff_id = s.id`;

const serviceView = (s) => ({
  id: s.id, name: s.name, kind: s.kind, minutes: s.minutes,
  price_pesewas: s.price_pesewas, price_label: fmtPrice(s.price_pesewas), active: s.active,
});

export function parseLogin(v, field = 'login') {
  const login = V.str(v, field, { min: 3, max: 32 }).toLowerCase();
  if (!/^[a-z0-9._-]+$/.test(login)) throw badRequest('login may only contain letters, digits, dot, dash and underscore', field);
  return login;
}

function parseService(b, { partial }) {
  const out = {};
  const opt = (k) => (partial ? b[k] !== undefined : true);
  if (opt('name')) out.name = V.str(b.name, 'name', { min: 2, max: 60 });
  if (opt('kind')) out.kind = V.oneOf(b.kind, 'kind', SERVICE_KINDS);
  if (opt('price_pesewas')) out.price_pesewas = V.int(b.price_pesewas, 'price_pesewas', { min: 0, max: 10_000_000 });
  if (b.minutes !== undefined || !partial) out.minutes = V.int(b.minutes ?? 0, 'minutes', { min: 0, max: 240 });
  if (b.active !== undefined) out.active = V.bool(b.active, 'active');
  return out;
}

/** Mounted at /api/admin behind guard('admin'). */
export function createAdminRouter(ctx) {
  const { pool, config, events } = ctx;
  const r = Router();

  // ---- staff ----
  r.get('/staff', async (req, res) => {
    const q = await pool.query(`${STAFF_SELECT} ORDER BY s.role, s.name, s.id`);
    res.json({ staff: q.rows.map(staffView) });
  });

  r.post('/staff', async (req, res) => {
    const b = V.bodyObject(req);
    V.onlyKeys(b, ['role', 'name', 'login', 'phone', 'password', 'display_name', 'specialty', 'bio', 'avg_cut_min', 'buffer_min']);
    const role = V.oneOf(b.role, 'role', ROLES);
    const name = V.str(b.name, 'name', { min: 2, max: 60 });
    const login = parseLogin(b.login);
    const phone = V.optionalPhone(b.phone, 'phone') ?? null;
    const password = V.password(b.password, 'password', { min: MIN_PASSWORD_LENGTH });
    const barberFields = {};
    if (role === 'barber') {
      barberFields.display_name = b.display_name === undefined ? name : V.str(b.display_name, 'display_name', { min: 2, max: 60 });
      barberFields.specialty = b.specialty === undefined ? '' : V.str(b.specialty, 'specialty', { min: 0, max: 80, allowEmpty: true });
      barberFields.bio = b.bio === undefined ? '' : V.str(b.bio, 'bio', { min: 0, max: 600, allowEmpty: true });
      barberFields.avg_cut_min = b.avg_cut_min === undefined ? 30 : V.int(b.avg_cut_min, 'avg_cut_min', { min: 10, max: 120 });
      barberFields.buffer_min = b.buffer_min === undefined ? 5 : V.int(b.buffer_min, 'buffer_min', { min: 0, max: 30 });
    } else {
      for (const k of ['display_name', 'specialty', 'bio', 'avg_cut_min', 'buffer_min']) {
        if (b[k] !== undefined) throw badRequest(`${k} only applies to barbers`, k);
      }
    }
    const hash = await bcrypt.hash(password, config.bcryptRounds);
    const staffId = await withTx(pool, async (db) => {
      const taken = await db.query('SELECT 1 FROM staff WHERE login=$1', [login]);
      if (taken.rowCount) throw conflict('login_taken', 'That login is already in use');
      const ins = await db.query(
        'INSERT INTO staff (role, name, login, phone, password_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [role, name, login, phone, hash],
      );
      if (role === 'barber') {
        const sort = (await db.query('SELECT COALESCE(max(sort), 0) + 1 AS n FROM barbers')).rows[0].n;
        await db.query(
          `INSERT INTO barbers (staff_id, display_name, specialty, bio, avg_cut_min, buffer_min, public_phone, sort)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [ins.rows[0].id, barberFields.display_name, barberFields.specialty, barberFields.bio, barberFields.avg_cut_min, barberFields.buffer_min, phone, sort],
        );
      }
      await recordAudit(db, actorOf(req.user), { action: 'staff_created', summary: `${req.user.name} created the ${role} account for ${name}` });
      return ins.rows[0].id;
    });
    const q = await pool.query(`${STAFF_SELECT} WHERE s.id=$1`, [staffId]);
    res.status(201).json({ staff: staffView(q.rows[0]) });
  });

  // Role and login are fixed after creation. Changeable: name, phone, active, password (reset).
  r.put('/staff/:id', async (req, res) => {
    const id = V.id(req.params.id, 'id');
    const b = V.bodyObject(req);
    V.onlyKeys(b, ['name', 'phone', 'active', 'password']);
    const sets = {};
    if (b.name !== undefined) sets.name = V.str(b.name, 'name', { min: 2, max: 60 });
    if (b.phone !== undefined) sets.phone = V.optionalPhone(b.phone, 'phone');
    if (b.active !== undefined) sets.active = V.bool(b.active, 'active');
    if (b.password !== undefined) {
      const pw = V.password(b.password, 'password', { min: MIN_PASSWORD_LENGTH });
      sets.password_hash = await bcrypt.hash(pw, config.bcryptRounds);
    }
    const keys = Object.keys(sets);
    if (!keys.length) throw badRequest('Provide at least one field to update');
    if (sets.active === false && id === req.user.id) throw conflict('cannot_deactivate_self', 'You cannot deactivate your own account');

    let barberId = null;
    await withTx(pool, async (db) => {
      const cur = await db.query('SELECT id, role, active, name FROM staff WHERE id=$1 FOR UPDATE', [id]);
      if (!cur.rowCount) throw notFound('Staff member not found');
      if (sets.active === false && cur.rows[0].role === 'admin' && cur.rows[0].active) {
        const others = await db.query("SELECT count(*) AS n FROM staff WHERE role='admin' AND active AND id<>$1", [id]);
        if (others.rows[0].n < 1) throw conflict('last_admin', 'There must be at least one active admin');
      }
      // Column names come from the fixed whitelist above; values are parameters.
      // A password reset also bumps token_version, which ends every existing session of that account.
      const assignments = keys.map((k, i) => `${k}=$${i + 2}`).concat(sets.password_hash ? ['token_version=token_version+1'] : []).join(', ');
      await db.query(`UPDATE staff SET ${assignments} WHERE id=$1`, [id, ...keys.map((k) => sets[k])]);
      const bar = await db.query('SELECT id FROM barbers WHERE staff_id=$1 FOR UPDATE', [id]);
      if (bar.rowCount) {
        barberId = bar.rows[0].id;
        if (sets.active !== undefined) {
          // A deactivated barber disappears from the public site and can no longer be the walk-in chair.
          await db.query(
            'UPDATE barbers SET active=$2, is_walkin_chair = CASE WHEN $2 THEN is_walkin_chair ELSE FALSE END WHERE id=$1',
            [barberId, sets.active],
          );
        }
        if (sets.phone !== undefined) await db.query('UPDATE barbers SET public_phone=$2 WHERE id=$1', [barberId, sets.phone]);
      }
      const who = cur.rows[0].name;
      const actor = actorOf(req.user);
      const note = (action, summary) => recordAudit(db, actor, { action, barberId, summary });
      if (sets.active !== undefined && sets.active !== cur.rows[0].active) {
        await note(sets.active ? 'account_switched_on' : 'account_switched_off', `${req.user.name} switched ${who}'s account ${sets.active ? 'on' : 'off'}`);
      }
      if (sets.password_hash) await note('staff_password_reset', `${req.user.name} reset ${who}'s password`);
      if (sets.name !== undefined || sets.phone !== undefined) await note('staff_updated', `${req.user.name} updated ${who}'s details`);
    });
    if (barberId) events.publish('queue_changed', { barber_id: barberId }, { barberId });
    const q = await pool.query(`${STAFF_SELECT} WHERE s.id=$1`, [id]);
    const out = { staff: staffView(q.rows[0]) };
    if (barberId && sets.active === false) {
      const open = await pool.query(
        "SELECT count(*) AS n FROM bookings WHERE barber_id=$1 AND date >= $2 AND status IN ('requested','confirmed')",
        [barberId, todayStr(ctx.now())],
      );
      out.open_bookings = open.rows[0].n;
    }
    res.json(out);
  });

  // ---- services ----
  r.get('/services', async (req, res) => {
    const q = await pool.query('SELECT * FROM services ORDER BY id');
    res.json({ services: q.rows.map(serviceView) });
  });

  r.post('/services', async (req, res) => {
    const b = V.bodyObject(req);
    V.onlyKeys(b, ['name', 'kind', 'minutes', 'price_pesewas', 'active']);
    const s = parseService(b, { partial: false });
    if (s.kind === 'fixed' && s.minutes < 5) throw badRequest('A fixed service needs minutes of at least 5', 'minutes');
    const ins = await pool.query(
      'INSERT INTO services (name, kind, minutes, price_pesewas, active) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [s.name, s.kind, s.minutes, s.price_pesewas, s.active ?? true],
    );
    await recordAudit(pool, actorOf(req.user), { action: 'service_created', summary: `${req.user.name} added the service ${s.name}` });
    res.status(201).json({ service: serviceView(ins.rows[0]) });
  });

  // Existing bookings keep their snapshot of duration and price, so edits only affect new bookings.
  r.put('/services/:id', async (req, res) => {
    const id = V.id(req.params.id, 'id');
    const b = V.bodyObject(req);
    V.onlyKeys(b, ['name', 'kind', 'minutes', 'price_pesewas', 'active']);
    const s = parseService(b, { partial: true });
    const keys = Object.keys(s);
    if (!keys.length) throw badRequest('Provide at least one field to update');
    const cur = await pool.query('SELECT * FROM services WHERE id=$1', [id]);
    if (!cur.rowCount) throw notFound('Service not found');
    const merged = { ...cur.rows[0], ...s };
    if (merged.kind === 'fixed' && merged.minutes < 5) throw badRequest('A fixed service needs minutes of at least 5', 'minutes');
    const assignments = keys.map((k, i) => `${k}=$${i + 2}`).join(', ');
    const up = await pool.query(`UPDATE services SET ${assignments} WHERE id=$1 RETURNING *`, [id, ...keys.map((k) => s[k])]);
    await recordAudit(pool, actorOf(req.user), { action: 'service_changed', summary: `${req.user.name} changed the service ${up.rows[0].name} (${keys.join(', ')})` });
    res.json({ service: serviceView(up.rows[0]) });
  });

  // ---- settings ----
  r.get('/settings', async (req, res) => {
    res.json({ settings: await getAllSettings(pool) });
  });

  r.put('/settings', async (req, res) => {
    const b = V.bodyObject(req);
    V.onlyKeys(b, Object.keys(SETTING_RULES));
    const entries = Object.entries(b).map(([k, v]) => [k, SETTING_RULES[k](v)]);
    if (!entries.length) throw badRequest('Provide at least one setting');
    await withTx(pool, async (db) => {
      for (const [k, v] of entries) {
        await db.query(
          'INSERT INTO settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
          [k, JSON.stringify(v)],
        );
      }
      const said = entries.map(([k, v]) => (k === 'booking_mode'
        ? `booking mode to ${v === 'auto' ? 'auto (requests confirm at once)' : 'clerk (the clerk confirms requests)'}`
        : `${k.replace(/_/g, ' ')} to ${v === null || v === '' ? 'empty' : v}`));
      await recordAudit(db, actorOf(req.user), { action: 'settings_changed', summary: `${req.user.name} set ${said.join(', ')}` });
    });
    res.json({ settings: await getAllSettings(pool) });
  });

  // ---- what a barber may edit on his own account ----
  const FLAGS = { can_edit_profile: 'profile', can_edit_portfolio: 'photos', can_edit_hours: 'hours and time off' };
  r.put('/barbers/:id/permissions', async (req, res) => {
    const id = V.id(req.params.id, 'id');
    const b = V.bodyObject(req);
    V.onlyKeys(b, Object.keys(FLAGS));
    const sets = Object.fromEntries(Object.keys(b).map((k) => [k, V.bool(b[k], k)]));
    const keys = Object.keys(sets);
    if (!keys.length) throw badRequest('Provide at least one permission');
    const row = await withTx(pool, async (db) => {
      const cur = await db.query('SELECT id, display_name FROM barbers WHERE id=$1 FOR UPDATE', [id]);
      if (!cur.rowCount) throw notFound('Barber not found');
      // Column names come from the FLAGS whitelist above (V.onlyKeys), never from free input.
      const assignments = keys.map((k, i) => `${k}=$${i + 2}`).join(', ');
      const up = await db.query(`UPDATE barbers SET ${assignments} WHERE id=$1 RETURNING can_edit_profile, can_edit_portfolio, can_edit_hours`, [id, ...keys.map((k) => sets[k])]);
      const said = keys.map((k) => `${sets[k] ? 'allowed' : 'stopped'} ${FLAGS[k]}`).join(', ');
      await recordAudit(db, actorOf(req.user), {
        action: 'barber_permissions_changed', barberId: id, summary: `${req.user.name} ${said} for ${cur.rows[0].display_name}`,
      });
      return up.rows[0];
    });
    res.json({ barber: { id, permissions: { profile: row.can_edit_profile, portfolio: row.can_edit_portfolio, hours: row.can_edit_hours } } });
  });

  // ---- walk-in chair ----
  // Body {enabled: true|false}. Only one chair can be the walk-in chair; enabling moves the flag.
  r.put('/barbers/:id/walkin-chair', async (req, res) => {
    const id = V.id(req.params.id, 'id');
    const b = V.bodyObject(req);
    V.onlyKeys(b, ['enabled']);
    const enabled = V.bool(b.enabled, 'enabled');
    const out = await withTx(pool, async (db) => {
      const cur = await db.query('SELECT id, display_name FROM barbers WHERE id=$1 AND active FOR UPDATE', [id]);
      if (!cur.rowCount) throw notFound('Barber not found');
      if (enabled) {
        const open = await db.query(
          "SELECT count(*) AS n FROM bookings WHERE barber_id=$1 AND date >= $2 AND status IN ('requested','confirmed')",
          [id, todayStr(ctx.now())],
        );
        if (open.rows[0].n > 0) {
          throw conflict('has_open_bookings', `${cur.rows[0].display_name} still has ${open.rows[0].n} upcoming booking(s); resolve them before making this the walk-in chair`);
        }
        await db.query('UPDATE barbers SET is_walkin_chair=FALSE WHERE is_walkin_chair AND id<>$1', [id]);
      }
      await db.query('UPDATE barbers SET is_walkin_chair=$2 WHERE id=$1', [id, enabled]);
      await recordAudit(db, actorOf(req.user), { action: 'walkin_chair_changed', barberId: id, summary: `${req.user.name} ${enabled ? 'made' : 'stopped'} ${cur.rows[0].display_name}'s chair ${enabled ? '' : 'being '}the walk-in chair` });
      return cur.rows[0];
    });
    events.publish('queue_changed', { barber_id: id }, { barberId: id });
    res.json({ barber: { id, display_name: out.display_name, initials: initials(out.display_name), is_walkin_chair: enabled } });
  });

  // ---- backup and restore (whole shop: database rows + photos, one .jsonl.gz file) ----
  r.get('/backup/status', async (req, res) => {
    res.json(await backupStatus(pool));
  });

  r.get('/backup', async (req, res) => {
    const now = ctx.now ? ctx.now() : new Date();
    await recordAudit(pool, actorOf(req.user), { action: 'backup_download', summary: `${req.user.name} downloaded a backup` });
    res.set({
      'content-type': 'application/gzip',
      'content-disposition': `attachment; filename="barber-backup-${now.toISOString().slice(0, 10)}.jsonl.gz"`,
      'cache-control': 'no-store',
    });
    await pipeline(Readable.from(backupLines(pool, now)), createGzip(), res);
  });

  r.post('/restore', express.raw({ type: () => true, limit: '60mb' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw badRequest('Choose a backup file to restore');
    const out = await restoreBackup(pool, req.body);
    const still = await pool.query('SELECT 1 FROM staff WHERE id=$1', [req.user.id]);
    await recordAudit(pool, { id: still.rowCount ? req.user.id : null, name: req.user.name }, {
      action: 'backup_restore', summary: `${req.user.name} restored a backup (${out.counts.bookings} bookings, ${out.counts.staff} staff, ${out.files} photos)`,
    });
    res.json({ ok: true, ...out });
  });

  return r;
}
