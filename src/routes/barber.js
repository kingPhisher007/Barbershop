import { randomBytes } from 'node:crypto';
import { unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { withTx } from '../db.js';
import { HttpError, badRequest, conflict, forbidden, notFound } from '../middleware/errors.js';
import * as V from '../middleware/validate.js';
import { BOOKING_SELECT, alertVars, serializeBooking } from '../services/bookings.js';
import { fmtTime, initials, todayStr } from '../util/dates.js';

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_PORTFOLIO_ITEMS = 24;
const MAX_HOURS_ROWS = 28;

/** Identify an image by its leading bytes. Returns {ext, mime} or null. Never trusts filename or client mimetype. */
export function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: 'png', mime: 'image/png' };
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  return null;
}

/** Validate and normalise a whole week. Returns rows sorted by weekday/start. */
export function parseHours(input) {
  if (!Array.isArray(input)) throw badRequest('hours must be an array', 'hours');
  if (input.length > MAX_HOURS_ROWS) throw badRequest(`hours may have at most ${MAX_HOURS_ROWS} ranges`, 'hours');
  const rows = input.map((h, i) => {
    if (h === null || typeof h !== 'object' || Array.isArray(h)) throw badRequest(`hours[${i}] must be an object`, 'hours');
    const weekday = V.int(h.weekday, `hours[${i}].weekday`, { min: 0, max: 6 });
    const start_min = V.int(h.start_min, `hours[${i}].start_min`, { min: 0, max: 1439 });
    const end_min = V.int(h.end_min, `hours[${i}].end_min`, { min: 1, max: 1440 });
    if (start_min >= end_min) throw badRequest(`hours[${i}]: start_min must be before end_min`, 'hours');
    return { weekday, start_min, end_min };
  });
  rows.sort((a, b) => a.weekday - b.weekday || a.start_min - b.start_min);
  for (let i = 1; i < rows.length; i++) {
    const p = rows[i - 1];
    const c = rows[i];
    if (p.weekday === c.weekday && c.start_min < p.end_min) {
      throw badRequest(`Overlapping hours on weekday ${c.weekday}: ${fmtTime(p.start_min)}-${fmtTime(p.end_min)} and ${fmtTime(c.start_min)}-${fmtTime(c.end_min)}`, 'hours');
    }
  }
  return rows;
}

const hoursView = (h) => ({
  weekday: h.weekday, start_min: h.start_min, end_min: h.end_min,
  start_label: fmtTime(h.start_min), end_label: fmtTime(h.end_min),
});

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
  r.get('/bookings', async (req, res) => {
    const date = req.query.date === undefined ? todayStr(ctx.now()) : V.date(req.query.date, 'date');
    const q = await pool.query(`${BOOKING_SELECT} WHERE b.barber_id=$1 AND b.date=$2 ORDER BY b.start_min, b.id`, [req.user.barberId, date]);
    res.json({
      date,
      bookings: q.rows.map((row) => ({ ...serializeBooking(row), customer: { name: row.customer_name, phone: row.customer_phone } })),
    });
  });

  // Every request still waiting for this barber's answer, today onwards, so none is missed on another day.
  r.get('/requests', async (req, res) => {
    const q = await pool.query(
      `${BOOKING_SELECT} WHERE b.barber_id=$1 AND b.status='requested' AND b.date >= $2 ORDER BY b.date, b.start_min, b.id`,
      [req.user.barberId, todayStr(ctx.now())],
    );
    res.json({ requests: q.rows.map((row) => ({ ...serializeBooking(row), customer: { name: row.customer_name, phone: row.customer_phone } })) });
  });

  function decide(action, toStatus, template) {
    r.post(`/bookings/:id/${action}`, async (req, res) => {
      const bookingId = V.id(req.params.id, 'id');
      const row = await withTx(pool, async (db) => {
        const q = await db.query(`${BOOKING_SELECT} WHERE b.id=$1 AND b.barber_id=$2 FOR UPDATE OF b`, [bookingId, req.user.barberId]);
        // Another barber's booking looks exactly like a missing one.
        if (!q.rowCount) throw notFound('Booking not found');
        const cur = q.rows[0];
        if (cur.status !== 'requested') throw conflict('invalid_state', `A booking that is ${cur.status} cannot be ${toStatus}`);
        await db.query('UPDATE bookings SET status=$1, updated_at=now() WHERE id=$2', [toStatus, cur.id]);
        return { ...cur, status: toStatus };
      });
      await alerts.notify(template, row.customer_phone, alertVars(row));
      events.publish('booking_updated', { booking_id: row.id, barber_id: row.barber_id, status: toStatus }, { barberId: row.barber_id });
      events.publish('queue_changed', { barber_id: row.barber_id, date: row.date }, { barberId: row.barber_id });
      res.json({ booking: { ...serializeBooking(row), customer: { name: row.customer_name, phone: row.customer_phone } } });
    });
  }
  decide('confirm', 'confirmed', 'booking_confirmed');
  decide('decline', 'declined', 'booking_declined');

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
    // Column names come from the fixed whitelist above, never from user input; values are parameters.
    const assignments = keys.map((k, i) => `${k}=$${i + 2}`).join(', ');
    await pool.query(`UPDATE barbers SET ${assignments} WHERE id=$1`, [req.user.barberId, ...keys.map((k) => sets[k])]);
    events.publish('queue_changed', { barber_id: req.user.barberId }, { barberId: req.user.barberId });
    res.json(await fullProfile(pool, req.user.barberId, todayStr(ctx.now())));
  });

  // ---- hours ----
  r.put('/hours', async (req, res) => {
    const b = V.bodyObject(req);
    V.onlyKeys(b, ['hours']);
    const rows = parseHours(b.hours);
    await withTx(pool, async (db) => {
      // Same lock the booking transaction takes, so a booking cannot slip in between delete and insert.
      await db.query('SELECT id FROM barbers WHERE id=$1 FOR UPDATE', [req.user.barberId]);
      await db.query('DELETE FROM working_hours WHERE barber_id=$1', [req.user.barberId]);
      for (const h of rows) {
        await db.query('INSERT INTO working_hours (barber_id, weekday, start_min, end_min) VALUES ($1,$2,$3,$4)', [req.user.barberId, h.weekday, h.start_min, h.end_min]);
      }
    });
    res.json({ hours: rows.map(hoursView) });
  });

  // ---- time off ----
  r.get('/time-off', async (req, res) => {
    const q = await pool.query('SELECT id, date, reason FROM time_off WHERE barber_id=$1 AND date >= $2 ORDER BY date', [req.user.barberId, todayStr(ctx.now())]);
    res.json({ time_off: q.rows });
  });

  r.post('/time-off', async (req, res) => {
    const b = V.bodyObject(req);
    const date = V.date(b.date, 'date');
    const reason = V.str(b.reason ?? '', 'reason', { min: 0, max: 120, allowEmpty: true });
    if (date < todayStr(ctx.now())) throw badRequest('date is in the past', 'date');
    const ins = await pool.query(
      `INSERT INTO time_off (barber_id, date, reason) VALUES ($1,$2,$3)
       ON CONFLICT (barber_id, date) DO UPDATE SET reason = EXCLUDED.reason RETURNING id, date, reason`,
      [req.user.barberId, date, reason],
    );
    const open = await pool.query(
      "SELECT count(*) AS n FROM bookings WHERE barber_id=$1 AND date=$2 AND status IN ('requested','confirmed')",
      [req.user.barberId, date],
    );
    res.status(201).json({ time_off: ins.rows[0], open_bookings_that_day: open.rows[0].n });
  });

  r.delete('/time-off/:id', async (req, res) => {
    const id = V.id(req.params.id, 'id');
    const d = await pool.query('DELETE FROM time_off WHERE id=$1 AND barber_id=$2', [id, req.user.barberId]);
    if (!d.rowCount) throw notFound('Time off not found');
    res.json({ ok: true });
  });

  // ---- portfolio ----
  r.post('/portfolio', async (req, res) => {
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
        return ins.rows[0];
      });
      res.status(201).json({ photo: { id: row.id, url: `/uploads/${row.image_path}`, caption: row.caption } });
    } catch (e) {
      if (written) await unlink(dest).catch(() => {});
      throw e;
    }
  });

  r.delete('/portfolio/:id', async (req, res) => {
    const id = V.id(req.params.id, 'id');
    const d = await pool.query('DELETE FROM portfolio WHERE id=$1 AND barber_id=$2 RETURNING image_path', [id, req.user.barberId]);
    if (!d.rowCount) throw notFound('Photo not found');
    // image_path is server-generated, but never let a bad row escape the upload dir.
    const file = path.join(config.uploadDir, path.basename(d.rows[0].image_path));
    await unlink(file).catch(() => {});
    res.json({ ok: true });
  });

  return r;
}
