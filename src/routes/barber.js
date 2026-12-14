import { randomBytes } from 'node:crypto';
import { unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { withTx } from '../db.js';
import { HttpError, badRequest, conflict, forbidden, notFound } from '../middleware/errors.js';
import * as V from '../middleware/validate.js';
import { actorOf, recordAudit } from '../services/audit.js';
import { addTimeOff, hoursView, parseHours, removeTimeOff, replaceHours } from '../services/barber-schedule.js';
import { BOOKING_SELECT, serializeBooking } from '../services/bookings.js';
import { fmtTime, initials, todayStr } from '../util/dates.js';

export { parseHours };
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_PORTFOLIO_ITEMS = 24;

/** Identify an image by its leading bytes. Returns {ext, mime} or null. Never trusts filename or client mimetype. */
export function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: 'png', mime: 'image/png' };
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  return null;
}

const profileView = (b) => ({
  id: b.id,
  display_name: b.display_name,
  initials: initials(b.display_name),
  specialty: b.specialty,
  bio: b.bio,
  avg_cut_min: b.avg_cut_min,
  buffer_min: b.buffer_min,
  public_phone: b.public_phone,
  is_walkin_chair: b.is_walkin_chair,
});

/** Mounted at /api/barber behind guard('barber'). Every query is scoped to req.user.barberId (taken from the DB). */
export function createBarberRouter(ctx) {
  const { pool, config, alerts, events } = ctx;
  const r = Router();

  // Everything below acts on the caller's own barber row only.
  r.use((req, res, next) => (req.user.barberId ? next() : next(forbidden('No active barber profile for this account'))));

  /** What this barber may edit, read from the database on every request so a change takes effect at once. */
  const loadPermissions = async (db, barberId) => {
    const q = await db.query('SELECT can_edit_profile, can_edit_portfolio, can_edit_hours FROM barbers WHERE id=$1', [barberId]);
    const b = q.rows[0];
    return { profile: b.can_edit_profile, portfolio: b.can_edit_portfolio, hours: b.can_edit_hours };
  };
  const notAllowed = (what) => forbidden(`Your account is not allowed to change ${what}. Ask the clerk.`, 'not_allowed');
  const needs = (kind, what) => async (req, res, next) => {
    try {
      if ((await loadPermissions(pool, req.user.barberId))[kind]) return next();
      next(notAllowed(what));
    } catch (e) {
      next(e);
    }
  };

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5, fieldSize: 2048, parts: 8 },
  }).single('image');
  const runUpload = (req, res) =>
    new Promise((resolve, reject) => {
      upload(req, res, (err) => {
        if (!err) return resolve();
        // Malformed multipart bodies surface as plain Errors; they are client errors, not 500s.
        reject(err?.name === 'MulterError' ? err : badRequest('Malformed upload', 'image'));
      });
    });

  // ---- bookings ----
  // His schedule only: requests wait with the clerk, and declined ones were never his.
  r.get('/bookings', async (req, res) => {
    const date = req.query.date === undefined ? todayStr(ctx.now()) : V.date(req.query.date, 'date');
    const q = await pool.query(`${BOOKING_SELECT} WHERE b.barber_id=$1 AND b.date=$2 AND b.status NOT IN ('requested','declined') ORDER BY b.start_min, b.id`, [req.user.barberId, date]);
    res.json({
      date,
      bookings: q.rows.map((row) => ({ ...serializeBooking(row), customer: { name: row.customer_name, phone: row.customer_phone } })),
    });
  });

  // ---- profile ----
  async function fullProfile(db, barberId, today) {
    const [b, portfolio, hours, off] = await Promise.all([
      db.query('SELECT * FROM barbers WHERE id=$1', [barberId]),
      db.query('SELECT id, image_path, caption FROM portfolio WHERE barber_id=$1 ORDER BY sort, id', [barberId]),
      db.query('SELECT weekday, start_min, end_min FROM working_hours WHERE barber_id=$1 ORDER BY weekday, start_min', [barberId]),
      db.query('SELECT id, date, reason FROM time_off WHERE barber_id=$1 AND date >= $2 ORDER BY date', [barberId, today]),
    ]);
    return {
      barber: profileView(b.rows[0]),
      portfolio: portfolio.rows.map((p) => ({ id: p.id, url: `/uploads/${p.image_path}`, caption: p.caption })),
      hours: hours.rows.map(hoursView),
      time_off: off.rows,
      permissions: await loadPermissions(db, barberId),
    };
  }

  r.get('/profile', async (req, res) => {
    res.json(await fullProfile(pool, req.user.barberId, todayStr(ctx.now())));
  });

  r.put('/profile', async (req, res) => {
    const b = V.bodyObject(req);
    V.onlyKeys(b, ['display_name', 'specialty', 'bio', 'avg_cut_min', 'buffer_min', 'public_phone']);
    const sets = {};
    if (b.display_name !== undefined) sets.display_name = V.str(b.display_name, 'display_name', { min: 2, max: 60 });
    if (b.specialty !== undefined) sets.specialty = V.str(b.specialty, 'specialty', { max: 80, allowEmpty: true, min: 0 });
    if (b.bio !== undefined) sets.bio = V.str(b.bio, 'bio', { max: 600, allowEmpty: true, min: 0 });
    if (b.avg_cut_min !== undefined) sets.avg_cut_min = V.int(b.avg_cut_min, 'avg_cut_min', { min: 10, max: 120 });
    if (b.buffer_min !== undefined) sets.buffer_min = V.int(b.buffer_min, 'buffer_min', { min: 0, max: 30 });
    if (b.public_phone !== undefined) sets.public_phone = V.optionalPhone(b.public_phone, 'public_phone');
    const keys = Object.keys(sets);
    if (!keys.length) throw badRequest('Provide at least one field to update');
    // All or nothing: one field he may not change refuses the whole request.
    const perms = await loadPermissions(pool, req.user.barberId);
    const CUT_FIELDS = ['avg_cut_min', 'buffer_min'];
    if (keys.some((k) => CUT_FIELDS.includes(k)) && !perms.hours) throw notAllowed('cut time or buffer');
    if (keys.some((k) => !CUT_FIELDS.includes(k)) && !perms.profile) throw notAllowed('your profile');
    // Column names come from the fixed whitelist above, never from user input; values are parameters.
    const assignments = keys.map((k, i) => `${k}=$${i + 2}`).join(', ');
    await withTx(pool, async (db) => {
      await db.query(`UPDATE barbers SET ${assignments} WHERE id=$1`, [req.user.barberId, ...keys.map((k) => sets[k])]);
      await recordAudit(db, actorOf(req.user), {
        action: 'barber_profile_updated', barberId: req.user.barberId, summary: `${req.user.name} updated their own profile (${keys.join(', ')})`,
      });
    });
    events.publish('queue_changed', { barber_id: req.user.barberId }, { barberId: req.user.barberId });
    res.json(await fullProfile(pool, req.user.barberId, todayStr(ctx.now())));
  });

  // ---- hours and time off (only when the clerk or admin has given this barber the permission) ----
  r.put('/hours', needs('hours', 'your working hours'), async (req, res) => {
    const b = V.bodyObject(req);
    V.onlyKeys(b, ['hours']);
    const rows = parseHours(b.hours);
    await withTx(pool, async (db) => {
      await replaceHours(db, req.user.barberId, rows);
      await recordAudit(db, actorOf(req.user), {
        action: 'barber_hours_changed', barberId: req.user.barberId, summary: `${req.user.name} changed their own working hours`,
      });
    });
    res.json({ hours: rows.map(hoursView) });
  });

  r.get('/time-off', async (req, res) => {
    const q = await pool.query('SELECT id, date, reason FROM time_off WHERE barber_id=$1 AND date >= $2 ORDER BY date', [req.user.barberId, todayStr(ctx.now())]);
    res.json({ time_off: q.rows });
  });

  r.post('/time-off', needs('hours', 'your time off'), async (req, res) => {
    const b = V.bodyObject(req);
    const date = V.date(b.date, 'date');
    const reason = V.str(b.reason ?? '', 'reason', { min: 0, max: 120, allowEmpty: true });
    const out = await withTx(pool, async (db) => {
      const result = await addTimeOff(db, req.user.barberId, { date, reason }, ctx.now());
      await recordAudit(db, actorOf(req.user), {
        action: 'barber_time_off_added', barberId: req.user.barberId, summary: `${req.user.name} took time off on ${date}${reason ? ` (${reason})` : ''}`,
      });
      return result;
    });
    res.status(201).json(out);
  });

  r.delete('/time-off/:id', needs('hours', 'your time off'), async (req, res) => {
    const id = V.id(req.params.id, 'id');
    await withTx(pool, async (db) => {
      const date = await removeTimeOff(db, req.user.barberId, id);
      await recordAudit(db, actorOf(req.user), {
        action: 'barber_time_off_removed', barberId: req.user.barberId, summary: `${req.user.name} removed their time off on ${date}`,
      });
    });
    res.json({ ok: true });
  });

  // ---- portfolio ----
  r.post('/portfolio', needs('portfolio', 'your photos'), async (req, res) => {
    await runUpload(req, res);
    if (!req.file) throw badRequest('Attach an image in the multipart field "image"', 'image');
    const kind = sniffImage(req.file.buffer);
    if (!kind) throw new HttpError(415, 'unsupported_media', 'Only JPEG, PNG or WebP images are accepted', { field: 'image' });
    const caption = V.str(req.body?.caption ?? '', 'caption', { min: 0, max: 100, allowEmpty: true });

    // Server-generated name; the client's filename and mimetype are ignored entirely.
    const filename = `${randomBytes(16).toString('hex')}.${kind.ext}`;
    const dest = path.join(config.uploadDir, filename);
    let written = false;
    try {
      const row = await withTx(pool, async (db) => {
        await db.query('SELECT id FROM barbers WHERE id=$1 FOR UPDATE', [req.user.barberId]); // serialise the cap check
        const c = await db.query('SELECT count(*) AS n, COALESCE(max(sort), 0) AS top FROM portfolio WHERE barber_id=$1', [req.user.barberId]);
        if (c.rows[0].n >= MAX_PORTFOLIO_ITEMS) throw conflict('portfolio_full', `A portfolio can hold at most ${MAX_PORTFOLIO_ITEMS} photos; delete one first`);
        await writeFile(dest, req.file.buffer, { flag: 'wx', mode: 0o644 });
        written = true;
        const ins = await db.query(
          'INSERT INTO portfolio (barber_id, image_path, caption, sort) VALUES ($1,$2,$3,$4) RETURNING id, image_path, caption',
          [req.user.barberId, filename, caption, c.rows[0].top + 1],
        );
        await recordAudit(db, actorOf(req.user), { action: 'barber_photo_added', barberId: req.user.barberId, summary: `${req.user.name} added a photo to their work` });
        return ins.rows[0];
      });
      res.status(201).json({ photo: { id: row.id, url: `/uploads/${row.image_path}`, caption: row.caption } });
    } catch (e) {
      if (written) await unlink(dest).catch(() => {});
      throw e;
    }
  });

  r.delete('/portfolio/:id', needs('portfolio', 'your photos'), async (req, res) => {
    const id = V.id(req.params.id, 'id');
    const d = await pool.query('DELETE FROM portfolio WHERE id=$1 AND barber_id=$2 RETURNING image_path', [id, req.user.barberId]);
    if (!d.rowCount) throw notFound('Photo not found');
    await recordAudit(pool, actorOf(req.user), { action: 'barber_photo_removed', barberId: req.user.barberId, summary: `${req.user.name} removed a photo from their work` });
    // image_path is server-generated, but never let a bad row escape the upload dir.
    const file = path.join(config.uploadDir, path.basename(d.rows[0].image_path));
    await unlink(file).catch(() => {});
    res.json({ ok: true });
  });

  return r;
}
