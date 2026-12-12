// Staff guard used by every staff route.
//
//   guard(...roles)  ->  [authenticate (JWT cookie), live (re-check the account in the DB),
//                         requireCsrf (X-Requested-With on mutating methods), requireRole(...roles)]
//
// `live` makes deactivation, role changes and password changes take effect immediately instead of when
// the 12h JWT expires: the role and barberId in `req.user` come from the database, not the token.
import { unauthorized } from './errors.js';

export function createStaffGuard(ctx) {
  const { pool, auth } = ctx;

  async function live(req, res, next) {
    try {
      const r = await pool.query(
        `SELECT s.id, s.role, s.name, s.active, s.token_version, b.id AS barber_id
           FROM staff s LEFT JOIN barbers b ON b.staff_id = s.id AND b.active
          WHERE s.id = $1`,
        [req.user.id],
      );
      const s = r.rows[0];
      if (!s || !s.active) return next(unauthorized());
      if (req.user.tv !== s.token_version) return next(unauthorized('Session expired, please sign in again'));
      req.user = { id: s.id, role: s.role, name: s.name, barberId: s.barber_id ?? null };
      res.set('Cache-Control', 'no-store');
      next();
    } catch (e) {
      next(e);
    }
  }

  /** Authenticated + still-active staff, any role, no CSRF check (GET-only use such as /auth/me, /events). */
  const anyStaff = [auth.authenticate, live];

  function guard(...roles) {
    return [auth.authenticate, live, auth.requireCsrf, ...(roles.length ? [auth.requireRole(...roles)] : [])];
  }
  return { guard, anyStaff, live };
}
