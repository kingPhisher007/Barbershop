# Barber app: work in progress (sprint 4 and clerk control finished, sprint 5 next)

Last updated 2026-12-13.

## Sprint 1 (look and feel): done
Design pages in design/ (landing, desktop booking, mobile booking).

## Sprint 2 (backend): done
Database, slot engine, public booking API, staff login, barber/clerk/admin routes, live events, alerts (console only). 129 tests. See API.md.

## Sprint 3 (customer website): done
Plain HTML/CSS/JS in public/, served by the same server. Pages:
- /            landing: hero, barbers (live), how it works, services and prices (live), footer with hours from the barbers' own hours
- /book        pick barber, service, day, time; name and WhatsApp number; request sent screen. ?barber=ID preselects
- /barber/:id  profile: bio, recent work, hours, call link
- /b/:token    booking status (refreshes every 15 s), cancel
- /bookings    this device's bookings ("Your usual" barber comes from these)
Tested in a real browser (Chromium) on a desktop and a 390 px phone: full booking, validation error, track, cancel, deep links, 404s. No script errors, no sideways scroll.

## Sprint 4 (staff screens): done
Separate page `public/staff.html`, served at /staff (code in public/js/staff/). Sign in at /staff/login.
- /staff/barber  (barber): Bookings (requests with Confirm/Decline, day list, call and WhatsApp links), Profile, Hours, Time off, Photos. New requests arrive live with a toast.
- /staff/clerk   (clerk or admin): board with one card per barber, big Next button (finish current, call next, alert the one after), No show / Left, Add walk-in. Updates live.
- /staff/account: change password. Admin screens (staff, services, settings, walk-in chair) are API-only for now.
New endpoint: GET /api/barber/requests. 131 backend tests pass.
Browser test (3 browsers at once: barber on a 390 px phone, clerk on desktop, customer): 29 checks passed. They cover login and wrong password, role guards, live requests, confirm and decline, walk-ins, Next, profile, hours, time off, photo upload (fake image rejected), password change, sign out, and no sideways scroll.

## Clerk control (after sprint 4): done
Spec `docs/superpowers/specs/2026-12-12-clerk-control-design.md`, plan `docs/superpowers/plans/2026-12-12-clerk-control.md`.
- Requests now wait for the clerk (Incoming). Her confirm forwards to the barber (alert + live toast) and tells the customer. She can change time or barber, decline with a reason, cancel, and book phone-ins.
- Barber account: read-only schedule, own profile and photos. Confirm/decline and `GET /api/barber/requests` are gone. Hours, time off, cut time and buffer are set by the clerk (Barbers tab) unless the admin switches that permission on for a barber.
- Admin tab: account on/off, per-barber permissions, `booking_mode` (`clerk` or `auto`).
- History tab: every change with who and when (`audit_log`).
- Backend tests: 158 pass (`test/clerk-control.test.js` is new). Browser check `test/ui/clerk-control.check.mjs`: 13/13 pass (clerk on desktop, barber and clerk on a 390 px phone).
- Upgrade note: existing barbers lose hours/time-off/cut-time editing at deploy (permission defaults to off); the admin can switch it back per barber. Old `requested` bookings appear in Incoming. Photos on the free Render service are still lost on redeploy.

## Not done / not verified
- The headline font (Barlow Condensed) could not be loaded in the test sandbox, so the final look was checked with a fallback font. Check it on your machine.
- Admin screen covers account on/off, permissions and booking mode only; adding staff, prices and other settings is still API-only
- No blocking of customers who keep no-showing (not asked for yet)
- The move form can only offer times the public slot list shows as free, so a booking cannot be nudged by a few minutes inside its own old slot from the screen (the API allows it)
- WhatsApp/SMS to the clerk for a new request: not built; she sees it live on the desk
- "Install the app" section from the design: left out until the PWA exists (sprint 5)
- Dockerfile, docker-compose.yml, render.yaml: never built or run
- Hubtel and WhatsApp providers: never tried against the real services
- No automated tests for the website yet (checked by hand-run browser script only)

## Next
- Optional: admin screens
- Sprint 5: installable app (PWA), docs, final tests, zip

## Run it
    cp .env.example .env     # set DATABASE_URL, JWT_SECRET, SEED_PASSWORD
    npm install
    npm run migrate && npm run seed
    npm start                # http://localhost:3000
    npm test                 # needs Postgres binaries; on Fedora: PG_BIN=/usr/bin npm test

## Backup and restore (2026-12-13)
Admin tab > Backup and restore: download one `.jsonl.gz` (database + photos), restore replaces everything, reminder dot on the Admin tab when no backup in 7 days. 172 tests pass; browser check `test/ui/backup.check.mjs` 5/5. Use it before the free Render database expires, and restore into the new database.

## Sprint 5: installable and phone-tuned (2026-12-14)
- PWA: two manifests (customer "Book a cut", staff "Shop desk"), barber-pole icons (any, maskable, Apple), service worker (open instantly, offline page, photos kept, API never cached), install button with iPhone hint.
- Speed: gzip on everything except the live stream, web fonts no longer block the first paint, scripts preloaded together, uploaded photos cached 30 days, customer page loads shop and barbers in parallel and fills opening hours afterwards. First load is about 27 KB over the wire.
- Phone fit: notch and home-bar safe areas, dynamic viewport height, no double-tap delay, film-grain overlay off on phones, every tap target 44px or more.
- 187 backend tests pass; browser checks: clerk-control 13/13, backup 5/5, mobile (3 phone sizes, all screens) clean, pwa 8/8.
- Not done: real WhatsApp/SMS providers untried, push notifications for the clerk, no-show handling, more admin screens, Docker files never built.
