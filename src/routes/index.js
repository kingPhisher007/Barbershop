// Route mounting. `api` is an Express Router mounted at /api.
import { createStaffGuard } from '../middleware/staff.js';
import { createAdminRouter } from './admin.js';
import { createAuthRouter } from './auth.js';
import { createBarberRouter } from './barber.js';
import { createBookingsRouter } from './bookings.js';
import { createCatalogRouter } from './catalog.js';
import { createClerkRouter } from './clerk.js';
import { createMeRouter } from './me.js';
import { createShopRouter } from './shop.js';

export function mountPublicRoutes(api, ctx) {
  api.use(createShopRouter(ctx));
  api.use(createCatalogRouter(ctx));
  api.use(createBookingsRouter(ctx));
  api.use(createMeRouter(ctx));
}

// Called from app.js after the public routes and before the /api 404 handler.
// guard(...roles) = authenticate + live account re-check + CSRF header on mutations + role check.
export function mountStaffRoutes(api, ctx) {
  const { guard, anyStaff } = createStaffGuard(ctx);
  api.use('/auth', createAuthRouter(ctx, { guard, anyStaff }));
  api.use('/barber', guard('barber'), createBarberRouter(ctx));
  api.use('/clerk', guard('clerk', 'admin'), createClerkRouter(ctx));
  api.use('/admin', guard('admin'), createAdminRouter(ctx));
  // Server-sent events: any signed-in staff member; each only receives what they may see.
  api.get('/events', anyStaff, (req, res) => ctx.events.connect(req, res, req.user));
}
