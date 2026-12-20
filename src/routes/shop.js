import { Router } from 'express';
import { getAllSettings } from '../services/catalog.js';

/** GET /api/health, GET /api/shop */
export function createShopRouter(ctx) {
  const { pool, config } = ctx;
  const r = Router();

  r.get('/health', async (req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ok', db: true, time: new Date().toISOString() });
    } catch {
      res.status(503).json({ status: 'degraded', db: false, time: new Date().toISOString() });
    }
  });

  r.get('/shop', async (req, res) => {
    const s = await getAllSettings(pool);
    res.json({
      messages: config.messagesOn, // do customers really get SMS or WhatsApp from this shop?
      name: s.shop_name || config.shopName,
      address: s.address ?? '',
      phone: s.phone ?? '',
      currency: s.currency ?? 'GHS',
      timezone: s.timezone ?? 'Africa/Accra',
      booking_window_days: s.booking_window_days ?? 30,
      arrive_early_min: s.arrive_early_min ?? 5,
    });
  });

  return r;
}
