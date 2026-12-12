# Barber app (backend)

Booking and live-queue backend for a barber shop. Customers book a barber and a slot sized to that barber's average cut; barbers confirm or decline; a clerk runs the queue in the shop ("next" moves the line and alerts the person after); an admin manages staff, services and settings. Alerts go out by WhatsApp or SMS, plus live in-app events.

Node 22+, Express 5, Postgres 16. No build step.

## Run it

```
cp .env.example .env        # set DATABASE_URL and JWT_SECRET (openssl rand -hex 32)
npm install
npm run migrate && npm run seed
npm start                   # http://localhost:3000
```

`npm run seed` creates the shop settings, services, four barbers (one is the walk-in chair), a clerk and an admin. Passwords come from `SEED_PASSWORD`, or are generated and printed once. Store them: they are not shown again. Seeding is safe to re-run and never resets a password.

Or with Docker: `docker compose up --build` (app + Postgres 16). `render.yaml` describes a Render deployment; set `JWT_SECRET` there. These two files have been written but not yet built or run.

In production the server refuses to start without a real `JWT_SECRET`.

## Tests

```
npm test
```

Runs against a real Postgres 16: it starts a throwaway cluster on port 54329 (override with `TEST_PG_PORT`, or point at your own database with `TEST_DATABASE_URL`, which will be wiped). Binaries are expected in `/usr/lib/postgresql/16/bin` (`PG_BIN` to change). No real network is used; alert providers are faked.

## Alerts

`ALERT_PROVIDER` is `console` (default: logs and writes `alerts_log`), `hubtel` (SMS) or `whatsapp` (WhatsApp Cloud API with a pre-approved template). Fill the matching variables in `.env.example`. The two real providers have not yet been tried against the live services.

## Layout

```
src/app.js            Express app (createApp)
src/server.js         process entry
src/schema.sql        idempotent schema
src/routes/           public, auth, barber, clerk, admin
src/services/         slots, queue, events (SSE), bookings, alerts/
src/middleware/       auth, staff guard, validation, errors
public/               customer website: plain HTML/CSS/JS, no build step (index.html, css/, js/, js/views/)
public/staff.html     staff app at /staff (barber dashboard, clerk queue; code in js/staff/)
design/               Design canvas sources (reference only)
API.md                the contract the front end is built from
SPEC.md               original backend spec
```
