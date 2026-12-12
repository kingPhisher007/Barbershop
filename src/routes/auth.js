import bcrypt from 'bcryptjs';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { HttpError, badRequest } from '../middleware/errors.js';
import { clearAuthCookie, setAuthCookie, signToken } from '../middleware/auth.js';
import * as V from '../middleware/validate.js';

export const MIN_PASSWORD_LENGTH = 10;

const invalidCredentials = () => new HttpError(401, 'invalid_credentials', 'Invalid login or password');

function userView(row) {
  return { id: row.id, login: row.login, name: row.name, role: row.role, barber_id: row.barber_id ?? null };
}

/** POST /api/auth/login, /logout, /change-password; GET /api/auth/me */
export function createAuthRouter(ctx, { anyStaff, guard }) {
  const { pool, config } = ctx;
  const r = Router();

  // A hash to compare against when the login does not exist, so unknown logins cost the same as wrong passwords.
  let dummyHash;
  const getDummyHash = () => (dummyHash ??= bcrypt.hash('not-a-real-password', config.bcryptRounds));

  const tooMany = (req, res, next) => next(new HttpError(429, 'rate_limited', 'Too many sign-in attempts, please try again later'));
  // Failed attempts only (successful logins are not counted). One limiter per client IP, one per login name
  // (with a higher ceiling) so a botnet cannot hammer a single account either.
  const ipLimiter = rateLimit({
    windowMs: config.loginRateWindowMs,
    limit: config.loginRateMax,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: tooMany,
  });
  const loginLimiter = rateLimit({
    windowMs: config.loginRateWindowMs,
    limit: config.loginRateMax * 3,
    skipSuccessfulRequests: true,
    standardHeaders: false,
    legacyHeaders: false,
    keyGenerator: (req) => `login:${typeof req.body?.login === 'string' ? req.body.login.trim().toLowerCase().slice(0, 64) : ''}`,
    validate: { keyGeneratorIpFallback: false },
    handler: tooMany,
  });

  // Guessing the current password with a stolen session is throttled per account too.
  const changeLimiter = rateLimit({
    windowMs: config.loginRateWindowMs,
    limit: config.loginRateMax,
    skipSuccessfulRequests: true,
    standardHeaders: false,
    legacyHeaders: false,
    keyGenerator: (req) => `pw:${req.user?.id}`,
    validate: { keyGeneratorIpFallback: false },
    handler: tooMany,
  });

  // Login is the one mutating staff route without the CSRF header: there is no session to ride yet, and a
  // cross-site request cannot send a JSON body without a CORS preflight (which this API never approves).
  r.post('/login', ipLimiter, loginLimiter, async (req, res) => {
    const b = V.bodyObject(req);
    const login = V.str(b.login, 'login', { min: 1, max: 64 }).toLowerCase();
    const password = V.password(b.password, 'password');
    const q = await pool.query(
      `SELECT s.id, s.login, s.name, s.role, s.password_hash, s.active, s.token_version, bar.id AS barber_id
         FROM staff s LEFT JOIN barbers bar ON bar.staff_id = s.id AND bar.active
        WHERE s.login = $1`,
      [login],
    );
    const row = q.rows[0];
    const ok = await bcrypt.compare(password, row ? row.password_hash : await getDummyHash());
    if (!row || !ok || !row.active) throw invalidCredentials();
    setAuthCookie(res, config, signToken(config, row, row.barber_id));
    res.set('Cache-Control', 'no-store').json({ user: userView(row) });
  });

  r.post('/logout', ctx.auth.requireCsrf, (req, res) => {
    clearAuthCookie(res, config);
    res.json({ ok: true });
  });

  r.get('/me', anyStaff, async (req, res) => {
    const q = await pool.query('SELECT id, login, name, role FROM staff WHERE id=$1', [req.user.id]);
    res.json({ user: userView({ ...q.rows[0], barber_id: req.user.barberId }) });
  });

  r.post('/change-password', guard(), changeLimiter, async (req, res) => {
    const b = V.bodyObject(req);
    const current = V.password(b.current_password, 'current_password');
    const next = V.password(b.new_password, 'new_password', { min: MIN_PASSWORD_LENGTH });
    if (next === current) throw badRequest('new_password must differ from the current password', 'new_password');
    const q = await pool.query('SELECT id, login, name, role, password_hash FROM staff WHERE id=$1', [req.user.id]);
    const row = q.rows[0];
    if (!(await bcrypt.compare(current, row.password_hash))) {
      throw new HttpError(403, 'wrong_password', 'Current password is incorrect', { field: 'current_password' });
    }
    const hash = await bcrypt.hash(next, config.bcryptRounds);
    // Bumping token_version invalidates every session issued before this change.
    const up = await pool.query('UPDATE staff SET password_hash=$1, token_version=token_version+1 WHERE id=$2 RETURNING token_version', [hash, row.id]);
    // Give this browser a fresh session under the new version.
    setAuthCookie(res, config, signToken(config, { ...row, token_version: up.rows[0].token_version }, req.user.barberId));
    res.json({ ok: true });
  });

  return r;
}
