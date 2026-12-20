import path from 'node:path';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { createAuth } from './middleware/auth.js';
import { apiNotFound, errorHandler, notFound } from './middleware/errors.js';
import { mountPublicRoutes, mountStaffRoutes } from './routes/index.js';
import { getSetting } from './services/catalog.js';
import { customerManifest, sendPage, staffManifest } from './pages.js';
import { createAlerts } from './services/alerts/index.js';
import { EventHub } from './services/events.js';

export const helmetOptions = {
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:'],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
    },
  },
};

/** Scripts, styles and icons: the same files for every shop. */
export const staticFiles = (config) => express.static(config.publicDir, {
  index: false,
  setHeaders(res, file) {
    if (file.endsWith(`${path.sep}sw.js`)) {
      // Browsers must always re-check the service worker, and it may control everything under this shop's address.
      res.set({ 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': `${config.basePath}/` });
    } else if (file.includes(`${path.sep}icons${path.sep}`)) {
      res.set('Cache-Control', 'public, max-age=604800');
    }
  },
});

/**
 * One shop. Runs at the root of a server (tests) or mounted under config.basePath by src/platform/app.js.
 * @param pool    pg Pool (or a scopedPool for one shop)
 * @param config  from loadConfig()
 * @param extras  optional {alerts, events, now} overrides (tests inject a fixed clock)
 * @returns Express app; `app.locals.ctx` holds {pool, config, alerts, events, auth, now}
 */
export function createApp(pool, config, extras = {}) {
  const ctx = {
    pool,
    config,
    alerts: extras.alerts ?? createAlerts({ config, pool }),
    events: extras.events ?? new EventHub(),
    auth: createAuth(config),
    now: extras.now ?? (() => new Date()),
  };

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);
  app.locals.ctx = ctx;

  app.use(helmet(helmetOptions));
  // Smaller downloads on slow phone connections. The live stream is marked no-transform, which this respects.
  app.use(compression());
  app.use(cookieParser());
  app.use(express.json({ limit: '100kb' }));

  app.use(staticFiles(config));

  const shopName = async () => (await getSetting(pool, 'shop_name', null)) || config.shopName;
  const manifest = (build) => async (req, res) => res.set('Cache-Control', 'no-cache').type('application/manifest+json').send(JSON.stringify(build(await shopName(), config.basePath)));
  app.get('/manifest.webmanifest', manifest(customerManifest));
  app.get('/manifest-staff.webmanifest', manifest(staffManifest));

  // Photos live in the database, so they survive redeploys and are part of a backup. Names are random and never reused.
  app.get('/uploads/:name', async (req, res, next) => {
    const q = await pool.query('SELECT mime, bytes FROM photo_files WHERE name=$1', [req.params.name]);
    if (!q.rowCount) return next(notFound('Photo not found'));
    res.set('Cache-Control', 'public, max-age=2592000, immutable').type(q.rows[0].mime).send(q.rows[0].bytes);
  });

  const api = express.Router();
  mountPublicRoutes(api, ctx);
  mountStaffRoutes(api, ctx); // STAGE B hook (see src/routes/index.js)
  api.use(apiNotFound);
  app.use('/api', api);

  // Addresses people guess for signing in.
  app.get(['/admin', '/login', '/signin', '/sign-in'], (req, res) => res.redirect(302, `${config.basePath}/staff/`));

  // /staff and /staff/* open the staff app; any other GET that is not /api or /uploads opens the customer pages.
  app.use(async (req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/uploads/')) return next(notFound());
    const page = req.path === '/staff' || req.path.startsWith('/staff/') ? 'staff' : 'shop';
    sendPage(res, page, { shop: await shopName(), base: config.basePath });
  });

  app.use(errorHandler);
  return app;
}
