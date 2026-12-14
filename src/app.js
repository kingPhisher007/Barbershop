import { mkdirSync } from 'node:fs';
import path from 'node:path';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { createAuth } from './middleware/auth.js';
import { apiNotFound, errorHandler } from './middleware/errors.js';
import { mountPublicRoutes, mountStaffRoutes } from './routes/index.js';
import { createAlerts } from './services/alerts/index.js';
import { EventHub } from './services/events.js';

/**
 * @param pool    pg Pool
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
  mkdirSync(config.uploadDir, { recursive: true });

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);
  app.locals.ctx = ctx;

  app.use(
    helmet({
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
    }),
  );
  // Smaller downloads on slow phone connections. The live stream is marked no-transform, which this respects.
  app.use(compression());
  app.use(cookieParser());
  app.use(express.json({ limit: '100kb' }));

  app.use(
    express.static(config.publicDir, {
      setHeaders(res, file) {
        if (file.endsWith(`${path.sep}sw.js`)) {
          // Browsers must always re-check the service worker, and it may control the whole site.
          res.set({ 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' });
        } else if (file.includes(`${path.sep}icons${path.sep}`)) {
          res.set('Cache-Control', 'public, max-age=604800');
        }
      },
    }),
  );
  // Uploaded photo names are random and never reused, so phones can keep them.
  app.use('/uploads', express.static(config.uploadDir, { fallthrough: true, index: false, maxAge: '30d', immutable: true }));

  const api = express.Router();
  mountPublicRoutes(api, ctx);
  mountStaffRoutes(api, ctx); // STAGE B hook (see src/routes/index.js)
  api.use(apiNotFound);
  app.use('/api', api);

  // SPA fallbacks: /staff and /staff/* open the staff app; any other GET that is not /api or /uploads opens the customer site.
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/uploads/')) return next();
    const page = req.path === '/staff' || req.path.startsWith('/staff/') ? 'staff.html' : 'index.html';
    res.sendFile(path.join(config.publicDir, page), (err) => err && next(err));
  });

  app.use(errorHandler);
  return app;
}
