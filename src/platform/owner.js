// /owner/api: the site owner's controls. One owner, whose password is the OWNER_PASSWORD setting.
import { createHash, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { scopedPool } from '../db.js';
import { CSRF_HEADER, CSRF_VALUE } from '../middleware/auth.js';
import { HttpError, forbidden, unauthorized } from '../middleware/errors.js';
import * as V from '../middleware/validate.js';
import { backupLines } from '../services/backup.js';
import { parseLogin } from '../routes/admin.js';
import { createShop, listShops, parseSlug, resetAdmin, schemaOf, setShopActive, shopById } from './shops.js';

const COOKIE = 'owner_session';
const TTL_HOURS = 12;
const digest = (s) => createHash('sha256').update(s).digest();

export function createOwnerRouter({ pool, config, shops, alerts }) {
  const r = Router();
  const cookie = { httpOnly: true, sameSite: 'strict', secure: config.isProd, path: '/owner' };
  // Part of the password's hash is in the key, so changing the password ends every session.
  const key = createHash('sha256').update(`owner:${config.jwtSecret}:${config.ownerPassword}`).digest('hex');
  const tooMany = (req, res, next) => next(new HttpError(429, 'rate_limited', 'Too many tries, please wait a few minutes'));
  const limiter = rateLimit({ windowMs: config.loginRateWindowMs, limit: config.loginRateMax, skipSuccessfulRequests: true, legacyHeaders: false, handler: tooMany });
  const testLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 10, legacyHeaders: false, handler: tooMany });

  r.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.get(CSRF_HEADER) !== CSRF_VALUE) return next(forbidden(`Missing header ${CSRF_HEADER}: ${CSRF_VALUE}`, 'csrf_required'));
    next();
  });

  r.post('/login', limiter, (req, res) => {
    const password = V.password(V.bodyObject(req).password);
    if (!config.ownerPassword) throw new HttpError(503, 'owner_not_set', 'Set OWNER_PASSWORD on the server first');
    if (!timingSafeEqual(digest(password), digest(config.ownerPassword))) throw new HttpError(401, 'invalid_credentials', 'Wrong password');
    res.cookie(COOKIE, jwt.sign({ sub: 'owner' }, key, { algorithm: 'HS256', expiresIn: `${TTL_HOURS}h` }), { ...cookie, maxAge: TTL_HOURS * 3600 * 1000 });
    res.json({ ok: true });
  });
  r.post('/logout', (req, res) => { res.clearCookie(COOKIE, cookie); res.json({ ok: true }); });

  r.use((req, res, next) => {
    try {
      if (!config.ownerPassword) throw new Error('off');
      jwt.verify(req.cookies?.[COOKIE] ?? '', key, { algorithms: ['HS256'] });
      next();
    } catch { next(unauthorized()); }
  });

  const linkOf = (slug) => `${config.publicUrl}/${slug}/`;
  const view = (s) => ({ ...s, link: linkOf(s.slug), staff_link: `${linkOf(s.slug)}staff/` });

  r.get('/shops', async (req, res) => {
    res.json({ shops: (await listShops(pool)).map(view), messages: { provider: config.alertProvider, on: config.messagesOn } });
  });

  r.post('/shops', async (req, res) => {
    const b = V.bodyObject(req);
    V.onlyKeys(b, ['name', 'slug', 'phone', 'address', 'admin_name', 'admin_login']);
    const made = await createShop(pool, config, {
      name: V.str(b.name, 'name', { min: 2, max: 80 }),
      slug: parseSlug(b.slug),
      phone: V.optionalPhone(b.phone, 'phone') ?? null,
      address: V.str(b.address ?? '', 'address', { min: 0, max: 200, allowEmpty: true }),
      adminName: V.str(b.admin_name, 'admin_name', { min: 2, max: 60 }),
      adminLogin: parseLogin(b.admin_login, 'admin_login'),
    });
    res.status(201).json({ shop: view(made.shop), admin: made.admin });
  });

  r.put('/shops/:id', async (req, res) => {
    const id = V.id(req.params.id);
    const b = V.bodyObject(req);
    V.onlyKeys(b, ['active']);
    const shop = await setShopActive(pool, id, V.bool(b.active, 'active'));
    shops.changed(shop);
    res.json({ shop: view(shop) });
  });

  r.post('/shops/:id/reset-admin', async (req, res) => {
    const id = V.id(req.params.id);
    res.json({ admin: await resetAdmin(pool, config, id, V.str(V.bodyObject(req).login, 'login', { max: 64 }).toLowerCase()) });
  });

  r.get('/shops/:id/backup', async (req, res) => {
    const shop = await shopById(pool, V.id(req.params.id));
    const now = new Date();
    res.set({ 'content-type': 'application/gzip', 'content-disposition': `attachment; filename="${shop.slug}-backup-${now.toISOString().slice(0, 10)}.jsonl.gz"` });
    await pipeline(Readable.from(backupLines(scopedPool(pool, schemaOf(shop.id)), now)), createGzip(), res);
  });

  r.post('/test-message', testLimiter, async (req, res) => {
    const to = V.phone(V.bodyObject(req).phone, 'phone');
    if (!config.messagesOn) throw new HttpError(409, 'messages_off', 'Messages are not set up yet: add the Hubtel settings on the server');
    res.json({ result: await alerts.send({ to, text: 'Test message from your barber booking site. Messages are working.', template: 'test' }) });
  });
  return r;
}
