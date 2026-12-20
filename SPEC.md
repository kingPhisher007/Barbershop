# Barber app backend spec

> Original one-shop spec, kept for the rules it sets. Changed on 2026-12-20: many shops on one site (one database schema per shop, see README), photos in the database instead of UPLOAD_DIR, no seed in production, bookings ahead of walk-ins. README.md and API.md are current.

Customers book a barber online instead of queueing in the shop. Roles: customer (no password), barber, clerk, admin. **Clerk control (2026-12-12):** a booking request lands with the CLERK, who works it out (confirm, change time or barber, decline, cancel, phone-in bookings) and forwards it to the barber by confirming. A barber only sees his own schedule and manages his profile and best work; hours, time off, cut time and buffer are the clerk's, unless the admin gives a barber that permission. Every change is in a history log. The admin can switch accounts and permissions and set `booking_mode` (`clerk` or `auto`). See docs/superpowers/specs/2026-12-12-clerk-control-design.md. Barbers manage their own profile and portfolio. The CLERK also runs the live queue in the shop: when a barber finishes a customer the clerk presses "next", the queue moves, and the next customer is alerted. One barber can be flagged as the WALK-IN chair. No deposits; customers pay in the shop after the cut. Customers get a barber recommendation from past choices. Alerts go by WhatsApp or SMS (Ghana) plus in-app live events.

Timezone is Africa/Accra (UTC+0, no DST): store dates as DATE and times as minutes since midnight local. No timezone math.

## Stack and rules
- ESM, Express 5, pg, bcryptjs, jsonwebtoken, cookie-parser, helmet, express-rate-limit, multer (already in package.json). Tests: node:test + global fetch against `app.listen(0)`. No ORM, no TypeScript, no build step.
- Parameterized SQL only. Validate every input by hand (types, ranges, lengths). Phones: accept `+233XXXXXXXXX` or `0XXXXXXXXX`, normalise to `+233XXXXXXXXX`. Errors: JSON `{error:{code,message}}` with correct status.
- Staff auth: POST /api/auth/login `{login,password}`, bcrypt, JWT HS256 (secret from JWT_SECRET; refuse to start in production if unset or default) in an httpOnly SameSite=Lax cookie (Secure in production). Mutating staff routes also require header `X-Requested-With: barber-app`. Rate-limit login and public booking creation.
- Config via env: DATABASE_URL, JWT_SECRET, PORT, NODE_ENV, SHOP_NAME, UPLOAD_DIR, ALERT_PROVIDER (console|hubtel|whatsapp), HUBTEL_* and WHATSAPP_*. Provide `.env.example`.
- Express serves static files from `public/` and falls back to `public/index.html` for non-/api GET routes. Serves uploads from UPLOAD_DIR at /uploads.
- Files: src/server.js, src/app.js (exports createApp(pool, config)), src/config.js, src/db.js, src/schema.sql, src/migrate.js, src/seed.js, src/routes/*.js, src/services/{slots,queue,events}.js, src/services/alerts/{index,console,hubtel,whatsapp}.js, src/middleware/*.js, test/*.test.js, .env.example, Dockerfile, docker-compose.yml (app + postgres:16), render.yaml, .gitignore, API.md.

## Data model (src/schema.sql, idempotent)
- staff(id, role barber|clerk|admin, name, login unique, phone, password_hash, active)
- barbers(id, staff_id unique fk, display_name, specialty, bio, avg_cut_min 10..120, buffer_min default 5, public_phone, is_walkin_chair, active, sort)
- working_hours(barber_id, weekday 0-6 with 0=Sunday, start_min, end_min; several rows per day allowed; none = closed)
- time_off(barber_id, date, reason)
- services(id, name, kind avg|avg_plus|fixed, minutes, price_pesewas, active). duration = barber avg for 'avg', avg+minutes for 'avg_plus', minutes for 'fixed'.
- portfolio(id, barber_id, image_path, caption, sort)
- customers(id, name, phone unique, token unique random 32 bytes hex)
- bookings(id, customer_id, barber_id, service_id, date, start_min, duration_min, price_pesewas snapshot, status requested|confirmed|declined|cancelled|in_chair|done|no_show, manage_token unique, created_at, updated_at). Prevent double booking: transaction with `SELECT ... FOR UPDATE` on the barber row, then overlap check. Statuses requested/confirmed/in_chair block time.
- walkins(id, name, phone nullable, barber_id nullable, date, status waiting|in_chair|done|left, created_at, called_at)
- alerts_log(id, channel, to_phone, template, payload jsonb, status sent|failed|skipped, error, created_at)
- settings(key, value jsonb)

## Slot engine (src/services/slots.js, pure, unit tested)
Inputs: barber, service duration, date, working hours, time off, blocking bookings, `now` (injectable). Slot STEP = barber avg_cut_min + buffer_min (changed 2026-12-20: without the buffer every booking also blocked the next slot) (the product idea: slots are sized to the barber's average cut). A slot is available if [start, start+duration+buffer) is inside working hours, does not overlap blocking bookings or in-chair walk-ins, and for today starts at least 10 minutes after now. Return `[{start_min,end_min,label:'10:15 AM',available}]` including unavailable ones (flagged false so the UI can strike them through). Export `nextFree()` and `fmtTime(min)`.

## API (document every route with examples in API.md; it is the contract the front end is built from)
Public:
- GET /api/health
- GET /api/shop
- GET /api/barbers (specialty, avg_cut_min, next_free_today label, is_walkin_chair, initials, portfolio count)
- GET /api/barbers/:id (profile, portfolio, weekly hours)
- GET /api/services?barber_id= (each with computed duration_min and price)
- GET /api/barbers/:id/slots?date=YYYY-MM-DD&service_id=N
- POST /api/bookings `{barber_id,service_id,date,start_min,name,phone}` -> 201 `{booking, manage_token, customer_token}`. Upserts customer by phone, status requested, alerts the barber, pushes SSE. The walk-in chair barber cannot be booked: 409 with a clear code.
- GET /api/bookings/:manage_token (status, barber, service, date/time, arrive_by = start-5, estimated_done, and for today `ahead` and `est_wait_min` from the queue)
- POST /api/bookings/:manage_token/cancel
- GET /api/me/recommendation and GET /api/me/bookings, both with header `X-Customer-Token`. Recommendation: `{barber_id, reason:'last_visit'|'most_booked'|null}`.

Auth: POST /api/auth/login, POST /api/auth/logout, GET /api/auth/me, POST /api/auth/change-password.

Barber (role barber):
- GET /api/barber/bookings?date=
- POST /api/barber/bookings/:id/confirm and /decline (ownership and state transition checks; alerts the customer)
- GET/PUT /api/barber/profile (display_name, specialty, bio, avg_cut_min, buffer_min, public_phone)
- PUT /api/barber/hours (replace whole week)
- POST/DELETE /api/barber/time-off
- POST /api/barber/portfolio (multipart; jpeg/png/webp only, max 5 MB, verify magic bytes, random filenames) and DELETE /api/barber/portfolio/:id

Clerk (role clerk or admin):
- GET /api/clerk/board?date= : per barber the in-chair person plus the ordered waiting list (confirmed bookings by start time merged with walk-ins by arrival)
- POST /api/clerk/walkins `{name,phone?,barber_id?}` (defaults to the walk-in chair barber)
- POST /api/clerk/barbers/:id/next : completes whoever is in_chair (done), promotes the next waiting person to in_chair, and sends "you're next" to the person after that
- POST /api/clerk/bookings/:id/status (no_show, done, in_chair)
- POST /api/clerk/walkins/:id/status (left, done)

Admin:
- GET/POST/PUT /api/admin/staff (creating a barber also creates the barbers row)
- PUT /api/admin/services
- PUT /api/admin/settings
- PUT /api/admin/barbers/:id/walkin-chair

Live events: GET /api/events (SSE, staff-authenticated, heartbeat 25s) emitting `booking_requested`, `booking_updated`, `queue_changed` with minimal JSON. Barbers only get their own bookings; clerks and admins get all.

Alerts (src/services/alerts): templates booking_requested (to barber), booking_confirmed, booking_declined, you_are_next, booking_cancelled. Provider interface `send({to,text,template})`. `console` provider (default, used in tests) logs and writes alerts_log. `hubtel` calls the Hubtel SMS HTTP API from env credentials. `whatsapp` calls the WhatsApp Cloud API with a pre-approved template name from env. Providers never throw into the request path. No real network in tests.

## Seed (src/seed.js, safe to re-run)
Settings; services (Haircut avg GH₵40, Haircut + beard avg_plus 15 for GH₵60, Beard trim fixed 20 for GH₵25, Kids cut fixed 30 for GH₵30); barbers Kojo Mensah (Fades & tapers, avg 35), Yaw Boateng (Beards & line-ups, avg 30), Kwame Asare (Classic cuts & kids, avg 40), Sam (walk-in chair, avg 30); hours Mon-Sat 09:00-18:00; one clerk and one admin. Passwords come from env SEED_PASSWORD or are randomly generated and printed once. Never hard-code a default password in committed code.

## Quality bar
Real tests. Slots unit tests: step, buffer, overlap, today cutoff, time off, closed days. Integration tests against a real Postgres (fresh schema per run): booking creation, concurrent double-booking race (exactly one wins), validation errors, state transitions and ownership (barber A cannot touch barber B's bookings), clerk `next` flow including the you're-next alert, recommendation, auth and CSRF header required, upload validation. Postgres 16 binaries are at /usr/lib/postgresql/16/bin; run them as the `postgres` user (`su postgres -c ...`) into a scratch data dir on port 54329.
