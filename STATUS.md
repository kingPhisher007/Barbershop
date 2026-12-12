# Barber app: work in progress (sprint 4 of 5 finished)

Last updated 2026-12-12.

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

## Not done / not verified
- The headline font (Barlow Condensed) could not be loaded in the test sandbox, so the final look was checked with a fallback font. Check it on your machine.
- Admin screens in the browser (owner currently has no UI for staff, prices, settings); needs a decision on whether to add them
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
