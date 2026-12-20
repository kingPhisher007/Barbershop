// The hosted site: many shops on one server. Every shop is the app from src/app.js, mounted at /<slug> with its own
// database schema and its own session key. /owner is where the site owner adds shops.
import compression from 'compression';
import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { createApp, helmetOptions, staticFiles } from '../app.js';
import { scopedPool } from '../db.js';
import { apiNotFound, errorHandler, HttpError } from '../middleware/errors.js';
import { createAlerts } from '../services/alerts/index.js';
import { sendPage } from '../pages.js';
import { createOwnerRouter } from './owner.js';
import { findShop, schemaOf, shopSecret } from './shops.js';

const LOOKUP_MS = 15_000;

// Phones that used the old one-shop site still have its service worker in charge of the whole address. This replaces it and bows out.
const RETIRE_OLD_WORKER = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (/^(static|images)-v\\d+$/.test(k)) await caches.delete(k);
  await self.registration.unregister();
  for (const c of await self.clients.matchAll({ type: 'window' })) c.navigate(c.url);
})()));
`;

export function createPlatform(pool, config, extras = {}) {
  const running = new Map(); // shop id -> its Express app
  const lookups = new Map(); // slug -> {shop, at}

  const shops = {
    async get(slug) {
      const hit = lookups.get(slug);
      if (hit && Date.now() - hit.at < LOOKUP_MS) return hit.shop;
      const shop = await findShop(pool, slug);
      if (shop) lookups.set(slug, { shop, at: Date.now() }); // unknown names are not kept, so guesses cannot fill memory
      else lookups.delete(slug);
      return shop;
    },
    app(shop) {
      if (!running.has(shop.id)) {
        const shopConfig = { ...config, basePath: `/${shop.slug}`, shopName: shop.name, jwtSecret: shopSecret(config, shop.id) };
        running.set(shop.id, createApp(scopedPool(pool, schemaOf(shop.id)), shopConfig, extras));
      }
      return running.get(shop.id);
    },
    changed(shop) {
      lookups.delete(shop.slug);
      if (!shop.active) {
        running.get(shop.id)?.locals.ctx.events.close();
        running.delete(shop.id);
      }
    },
    close() { for (const a of running.values()) a.locals.ctx.events.close(); },
  };

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);
  app.locals.shops = shops;
  const alerts = extras.alerts ?? createAlerts({ config, pool: { query: async () => {} } }); // only for the owner's test message

  app.use(helmet(helmetOptions));
  app.get('/api/health', async (req, res) => {
    try { await pool.query('SELECT 1'); res.json({ status: 'ok', db: true }); } catch { res.status(503).json({ status: 'degraded', db: false }); }
  });
  app.get('/sw.js', (req, res) => res.set('Cache-Control', 'no-cache').type('js').send(RETIRE_OLD_WORKER));
  app.use(compression(), staticFiles(config));
  app.get('/', (req, res) => sendPage(res, 'message', { title: 'Open your barber shop\'s link', text: 'Each shop has its own booking page. Use the link your barber shop gave you.' }));

  app.use('/owner/api', cookieParser(), express.json({ limit: '20kb' }), createOwnerRouter({ pool, config, shops, alerts }), apiNotFound);
  app.get('/owner', (req, res) => sendPage(res, 'owner'));

  app.use('/:slug', async (req, res, next) => {
    const slug = req.params.slug;
    const shop = /^[a-z0-9-]{3,40}$/.test(slug) ? await shops.get(slug) : null;
    const isApi = req.path.startsWith('/api/');
    if (!shop) {
      if (isApi) throw new HttpError(404, 'not_found', 'No such shop');
      return sendPage(res, 'message', { title: 'Page not found', text: 'Check the link your barber shop gave you.' }, 404);
    }
    if (!shop.active) {
      if (isApi) throw new HttpError(503, 'shop_off', 'This shop is not taking bookings online right now');
      return sendPage(res, 'message', { title: shop.name, text: 'This shop is not taking bookings online right now. Please contact the shop.' }, 503);
    }
    // The app's pages need the closing slash (it is the scope the phone app and service worker cover).
    if (req.method === 'GET' && req.originalUrl.split('?')[0] === `/${slug}`) return res.redirect(302, `/${slug}/${req.originalUrl.slice(slug.length + 1)}`);
    shops.app(shop)(req, res, next);
  });
  app.use((req, res) => sendPage(res, 'message', { title: 'Page not found', text: 'Check the link your barber shop gave you.' }, 404));
  app.use(errorHandler);
  return app;
}
