import { Router } from 'express';
import { badRequest } from '../middleware/errors.js';
import * as V from '../middleware/validate.js';
import { slotsFor } from '../services/availability.js';
import { assertBookableDate, loadBarber, loadService, walkinChairError } from '../services/catalog.js';
import { nextFree, serviceDuration, slotStep } from '../services/slots.js';
import { fmtPrice, fmtTime, initials, todayStr } from '../util/dates.js';

/** GET /api/barbers, /api/barbers/:id, /api/services, /api/barbers/:id/slots */
export function createCatalogRouter(ctx) {
  const { pool } = ctx;
  const r = Router();

  r.get('/barbers', async (req, res) => {
    const now = ctx.now();
    const { rows } = await pool.query(
      `SELECT b.id, b.display_name, b.specialty, b.avg_cut_min, b.buffer_min, b.is_walkin_chair,
              (SELECT count(*) FROM portfolio p WHERE p.barber_id = b.id) AS portfolio_count
         FROM barbers b WHERE b.active ORDER BY b.sort, b.id`,
    );
    const today = todayStr(now);
    const barbers = await Promise.all(
      rows.map(async (b) => {
        let label = null;
        if (!b.is_walkin_chair) {
          const slots = await slotsFor(pool, b, b.avg_cut_min, today, now);
          label = nextFree(slots)?.label ?? null;
        }
        return {
          id: b.id,
          display_name: b.display_name,
          initials: initials(b.display_name),
          specialty: b.specialty,
          avg_cut_min: b.avg_cut_min,
          is_walkin_chair: b.is_walkin_chair,
          next_free_today: label,
          portfolio_count: b.portfolio_count,
        };
      }),
    );
    res.json({ barbers });
  });

  r.get('/barbers/:id', async (req, res) => {
    const barberId = V.id(req.params.id, 'id');
    const b = await loadBarber(pool, barberId);
    const [portfolio, hours] = await Promise.all([
      pool.query('SELECT id, image_path, caption FROM portfolio WHERE barber_id=$1 ORDER BY sort, id', [b.id]),
      pool.query('SELECT weekday, start_min, end_min FROM working_hours WHERE barber_id=$1 ORDER BY weekday, start_min', [b.id]),
    ]);
    res.json({
      barber: {
        id: b.id,
        display_name: b.display_name,
        initials: initials(b.display_name),
        specialty: b.specialty,
        bio: b.bio,
        avg_cut_min: b.avg_cut_min,
        buffer_min: b.buffer_min,
        public_phone: b.public_phone,
        is_walkin_chair: b.is_walkin_chair,
      },
      portfolio: portfolio.rows.map((p) => ({ id: p.id, url: `/uploads/${p.image_path}`, caption: p.caption })),
      hours: hours.rows.map((h) => ({
        weekday: h.weekday, start_min: h.start_min, end_min: h.end_min,
        start_label: fmtTime(h.start_min), end_label: fmtTime(h.end_min),
      })),
    });
  });

  r.get('/services', async (req, res) => {
    let barber = null;
    if (req.query.barber_id !== undefined) barber = await loadBarber(pool, V.id(req.query.barber_id, 'barber_id'));
    const { rows } = await pool.query('SELECT * FROM services WHERE active ORDER BY id');
    res.json({
      services: rows.map((s) => ({
        id: s.id,
        name: s.name,
        kind: s.kind,
        duration_min: barber ? serviceDuration(s, barber) : s.kind === 'fixed' ? s.minutes : null,
        extra_min: s.kind === 'avg_plus' ? s.minutes : 0,
        price_pesewas: s.price_pesewas,
        price_label: fmtPrice(s.price_pesewas),
      })),
    });
  });

  r.get('/barbers/:id/slots', async (req, res) => {
    const barberId = V.id(req.params.id, 'id');
    const date = V.date(req.query.date, 'date');
    if (req.query.service_id === undefined) throw badRequest('service_id is required', 'service_id');
    const serviceId = V.id(req.query.service_id, 'service_id');
    const now = ctx.now();
    await assertBookableDate(pool, date, now);
    const barber = await loadBarber(pool, barberId);
    if (barber.is_walkin_chair) throw walkinChairError();
    const service = await loadService(pool, serviceId);
    const duration = serviceDuration(service, barber);
    const slots = await slotsFor(pool, barber, duration, date, now);
    res.json({
      barber_id: barber.id,
      service_id: service.id,
      date,
      duration_min: duration,
      step_min: slotStep(barber),
      slots,
    });
  });

  return r;
}

