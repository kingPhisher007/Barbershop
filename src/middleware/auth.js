// Staff auth: JWT (HS256) in an httpOnly SameSite=Lax cookie, role guard, CSRF header check.
import jwt from 'jsonwebtoken';
import { forbidden, unauthorized } from './errors.js';

export const COOKIE_NAME = 'barber_session';
export const CSRF_HEADER = 'x-requested-with';
export const CSRF_VALUE = 'barber-app';

/** Payload: { sub: staffId, role, name, bid: barberId|null, tv: token_version } */
export function signToken(config, staff, barberId = null) {
  return jwt.sign({ sub: staff.id, role: staff.role, name: staff.name, bid: barberId, tv: staff.token_version ?? 0 }, config.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: `${config.jwtTtlHours}h`,
  });
}

export function verifyToken(config, token) {
  try {
    const p = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    return { id: p.sub, role: p.role, name: p.name, barberId: p.bid ?? null, tv: p.tv ?? 0 };
  } catch {
    return null;
  }
}

export function setAuthCookie(res, config, token) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProd,
    maxAge: config.jwtTtlHours * 3600 * 1000,
    path: config.basePath || '/',
  });
}

export function clearAuthCookie(res, config) {
  res.clearCookie(COOKIE_NAME, { httpOnly: true, sameSite: 'lax', secure: config.isProd, path: config.basePath || '/' });
}

/**
 * Build the auth middleware set for a config.
 *   authenticate           -> sets req.user = {id, role, name, barberId} or 401
 *   requireRole(...roles)  -> 403 unless req.user.role in roles
 *   requireCsrf            -> non-GET/HEAD/OPTIONS need `X-Requested-With: barber-app`, else 403 csrf_required
 *   staff(...roles)        -> [authenticate, requireCsrf, requireRole(...roles)]  (use as router.use(staff('barber')))
 */
export function createAuth(config) {
  function authenticate(req, res, next) {
    const token = req.cookies?.[COOKIE_NAME];
    const user = token ? verifyToken(config, token) : null;
    if (!user) return next(unauthorized());
    req.user = user;
    next();
  }
  function requireRole(...roles) {
    return (req, res, next) => {
      if (!req.user) return next(unauthorized());
      if (!roles.includes(req.user.role)) return next(forbidden('You do not have access to this resource'));
      next();
    };
  }
  function requireCsrf(req, res, next) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    if (req.get(CSRF_HEADER) !== CSRF_VALUE) {
      return next(forbidden(`Missing header ${CSRF_HEADER}: ${CSRF_VALUE}`, 'csrf_required'));
    }
    next();
  }
  function staff(...roles) {
    return [authenticate, requireCsrf, ...(roles.length ? [requireRole(...roles)] : [])];
  }
  return { authenticate, requireRole, requireCsrf, staff };
}
