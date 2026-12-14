// Clerk control over each barber's schedule: cut time, buffer, hours and time off.
// Mounted by createClerkRouter, so every route here is clerk/admin only.
import { Router } from 'express';
import { withTx } from '../db.js';
import { notFound } from '../middleware/errors.js';
import * as V from '../middleware/validate.js';
import { actorOf, recordAudit } from '../services/audit.js';
import { addTimeOff, hoursView, parseCutSettings, parseHours, removeTimeOff, replaceHours, updateCutSettings } from '../services/barber-schedule.js';
import { loadBarber } from '../services/catalog.js';
import { todayStr } from '../util/dates.js';

export const permissionsOf = (b) => ({ profile: b.can_edit_profile, portfolio: b.can_edit_portfolio, hours: b.can_edit_hours });

export function createClerkBarbersRouter(ctx) {
  const { pool, events } = ctx;
  const r = Router();
  const changed = (barberId) => events.publish('queue_changed', { barber_id: barberId }, { barberId });

  r.get('/barbers', async (req, res) => {
    const today = todayStr(ctx.now());
    const { rows } = await pool.query('SELECT * FROM barbers WHERE active ORDER BY sort, id');
    const barbers = await Promise.all(rows.map(async (b) => {
      const [hours, off] = await Promise.all([
        pool.query('SELECT weekday, start_min, end_min FROM working_hours WHERE barber_id=$1 ORDER BY weekday, start_min', [b.id]),
        pool.query('SELECT id, date, reason FROM time_off WHERE barber_id=$1 AND date >= $2 ORDER BY date', [b.id, today]),
      ]);
      return {
        id: b.id, display_name: b.display_name, avg_cut_min: b.avg_cut_min, buffer_min: b.buffer_min,
        is_walkin_chair: b.is_walkin_chair, hours: hours.rows.map(hoursView), time_off: off.rows, permissions: permissionsOf(b),
      };
    }));
    res.json({ barbers });
  });

  r.put('/barbers/:id/settings', async (req, res) => {
    const id = V.id(req.params.id, 'id');
    const b = V.bodyObject(req);
    V.onlyKeys(b, ['avg_cut_min', 'buffer_min']);
    const settings = parseCutSettings(b);
    await withTx(pool, async (db) => {
      const barber = await loadBarber(db, id, { lock: true });
      await updateCutSettings(db, id, settings);
      const parts = [];
      if (settings.avg_cut_min !== undefined) parts.push(`cut time to ${settings.avg_cut_min} min`);
      if (settings.buffer_min !== undefined) parts.push(`buffer to ${settings.buffer_min} min`);
      await recordAudit(db, actorOf(req.user), {
        action: 'barber_settings_changed', barberId: id, summary: `${req.user.name} set ${barber.display_name}'s ${parts.join(' and ')}`,
      });
    });
    changed(id);
    const row = (await pool.query('SELECT avg_cut_min, buffer_min FROM barbers WHERE id=$1', [id])).rows[0];
    res.json({ barber: { id, ...row } });
  });

  r.put('/barbers/:id/hours', async (req, res) => {
    const id = V.id(req.params.id, 'id');
    const b = V.bodyObject(req);
    V.onlyKeys(b, ['hours']);
    const rows = parseHours(b.hours);
    await withTx(pool, async (db) => {
      const barber = await loadBarber(db, id);
      await replaceHours(db, id, rows);
      await recordAudit(db, actorOf(req.user), {
        action: 'barber_hours_changed', barberId: id, summary: `${req.user.name} changed ${barber.display_name}'s working hours`,
      });
    });
    changed(id);
    res.json({ hours: rows.map(hoursView) });
  });

  r.post('/barbers/:id/time-off', async (req, res) => {
    const id = V.id(req.params.id, 'id');
    const b = V.bodyObject(req);
    V.onlyKeys(b, ['date', 'reason']);
    const date = V.date(b.date, 'date');
    const reason = V.str(b.reason ?? '', 'reason', { min: 0, max: 120, allowEmpty: true });
    const out = await withTx(pool, async (db) => {
      const barber = await loadBarber(db, id);
      const result = await addTimeOff(db, id, { date, reason }, ctx.now());
      await recordAudit(db, actorOf(req.user), {
        action: 'barber_time_off_added', barberId: id,
        summary: `${req.user.name} gave ${barber.display_name} time off on ${date}${reason ? ` (${reason})` : ''}`,
      });
      return result;
    });
    changed(id);
    res.status(201).json(out);
  });

  r.delete('/barbers/:id/time-off/:tid', async (req, res) => {
    const id = V.id(req.params.id, 'id');
    const tid = V.id(req.params.tid, 'tid');
    await withTx(pool, async (db) => {
      const barber = await db.query('SELECT display_name FROM barbers WHERE id=$1', [id]);
      if (!barber.rowCount) throw notFound('Barber not found');
      const date = await removeTimeOff(db, id, tid);
      await recordAudit(db, actorOf(req.user), {
        action: 'barber_time_off_removed', barberId: id, summary: `${req.user.name} removed ${barber.rows[0].display_name}'s time off on ${date}`,
      });
    });
    changed(id);
    res.json({ ok: true });
  });

  return r;
}
