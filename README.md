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

Staff screens at `/staff`: the **clerk desk** (Queue, Incoming, Day, Barbers, History; plus Admin for the admin) and the **barber** screen (read-only schedule, profile, photos). A browser check of these screens is in `test/ui/clerk-control.check.mjs` (needs Playwright; run `PG_BIN=/usr/bin node test/ui/clerk-control.check.mjs`).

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

## Installing on a phone (PWA)

Both apps can be put on a phone's home screen and open full-screen like a normal app:

- **Customers:** the shop site (`/`). The "Add the app to your home screen" button is in the footer.
- **Barbers and clerk:** the staff app (`/staff/`). The button is on the Account page. It installs as its own app, "Shop desk", with a brass icon, so it does not mix with the customer one.
- **iPhone:** there is no install button on iOS; tap Share, then "Add to Home Screen". The footer and Account page say so.
- It needs **HTTPS** (Render gives you that; `localhost` also works for testing).

What the service worker (`public/sw.js`) does: keeps the page shell, scripts, styles and icons on the phone so the app opens at once, shows `offline.html` if the phone has no internet and the page was never opened before, and keeps barber photos once seen. Everything under `/api/` (bookings, the queue, the live stream) always goes to the network and is never stored.

Things to remember when changing the front end:

- Adding or removing a script file under `public/js/` means updating the `<link rel="modulepreload">` lines in `index.html` / `staff.html` (a test fails until they match) and, for a new entry script, the `PRECACHE` list in `sw.js`.
- If you change `sw.js` rules, bump `VERSION` at its top; old caches are deleted when the new one activates.
- Icons are drawn in `scripts/make-icons.mjs` (needs Playwright); run it to regenerate `public/icons/`.
- Phone-size checks (not part of `npm test`): `node test/ui/mobile.check.mjs` (every screen at 360, 390 and 430 px wide: no sideways scroll, every tap target 44px or more, inputs 16px or more so iOS does not zoom) and `node test/ui/pwa.check.mjs` (service worker, offline, installability, download size). Use `PG_BIN=/usr/bin` on Fedora.
