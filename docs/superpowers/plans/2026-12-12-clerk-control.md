# Clerk Control Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the clerk the control point for bookings and barber schedules, reduce the barber account to schedule + profile + portfolio, and add admin controls and a history log.

**Architecture:** Additive changes to the existing Node/Express/Postgres app. `requested` keeps meaning "waiting for the clerk". New clerk routes own confirm/move/decline/cancel/create and barber schedule settings; barber routes lose those powers and gain per-barber permission flags. One `audit_log` table records every change. The staff front end (`public/js/staff/`) gets a clerk desk with tabs.

**Tech Stack:** Node >= 22.9, Express 5, pg, plain HTML/CSS/JS (no build step), `node --test` with a throwaway Postgres (`PG_BIN=/usr/bin npm test` on Fedora; the sandbox default `/usr/lib/postgresql/16/bin`).

**Spec:** `docs/superpowers/specs/2026-12-12-clerk-control-design.md`

No git repository exists in this folder (the user's repo is elsewhere), so there are no commit steps. The final task builds the zip.

## Global Constraints

- Schema changes are idempotent and additive (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`) in `src/schema.sql`; the app is live on Render with existing rows.
- All 131 existing tests keep passing, after the intended edits to tests that used barber confirm/decline.
- Staff mutations require header `x-requested-with: barber-app` (test helper `as(cookie, method, url, body)` already sends it).
- Errors use `HttpError` helpers in `src/middleware/errors.js` (`badRequest`, `conflict(code, msg)`, `notFound`, `forbidden`); validation uses `src/middleware/validate.js` (`V.*`).
- Times are minutes since midnight, timezone Africa/Accra (UTC+0); use `fmtTime` from `src/util/dates.js` for labels.
- Alerts never fail a request: call `alerts.notify(template, phone, vars)` after commit. Live events: `events.publish(type, data, { barberId })`; `barberId: null` reaches clerk/admin only.
- Defaults: `booking_mode` = `clerk`; barber flags `can_edit_profile` = true, `can_edit_portfolio` = true, `can_edit_hours` = false (hours, time off, cut time, buffer).
- Front end follows existing helpers: `h`/`fill` from `public/js/dom.js`, `toast/field/busy/confirmButton` from `public/js/staff/ui.js`, styles in `public/css/staff.css`.

## Review Focus

1. Two taps or two clerks on the same request: second confirm/decline gets 409 `invalid_state`, and no second alert is sent.
2. Moving a booking by a few minutes inside its own old slot succeeds (its own slot must not count as a clash); moving onto another booking's slot gives 409 `slot_unavailable` and changes nothing.
3. Customer cancels a booking still `requested`: the barber is not alerted (he never knew of it); the clerk gets a live update.
4. A barber with a flag off who sends a mixed body (one allowed field, one forbidden) gets 403 `not_allowed` and nothing is saved.
5. Data from before the upgrade: `requested` bookings appear in Incoming; barbers with no phone get alerts `skipped`, not errors; moving to a deactivated barber gives 404.

---

## File Structure

- `src/schema.sql` (modify): `audit_log` table, three barber flag columns.
- `src/services/audit.js` (create): `recordAudit`, `listAudit`.
- `src/services/booking-write.js` (create): `placeBooking`, `moveBooking`.
- `src/services/barber-schedule.js` (create): hours/time-off/cut-settings writes shared by barber and clerk routes.
- `src/services/bookings.js` (modify): add `barberAlertPhone`.
- `src/services/availability.js` (modify): `excludeBookingId` option.
- `src/services/catalog.js` (modify): `getBookingMode`.
- `src/services/alerts/index.js` (modify): new templates.
- `src/routes/bookings.js`, `barber.js`, `clerk.js`, `admin.js` (modify); `src/routes/clerk-bookings.js`, `src/routes/clerk-barbers.js` (create).
- `public/js/staff/*` (modify/create, see Tasks 7-9), `public/css/staff.css` (modify).
- Tests: `test/clerk-control.test.js` (create); `test/staff.test.js`, `test/booking.test.js`, `test/alerts.test.js` (modify).

---

### Task 1: Audit log

**Files:** Modify `src/schema.sql`, `src/routes/clerk.js`; Create `src/services/audit.js`; Test `test/clerk-control.test.js`

**Interfaces:**
- Produces: `recordAudit(db, actor: {id: number|null, name: string}, {action: string, barberId?: number|null, bookingId?: number|null, summary: string}): Promise<void>` (pass the transaction client when inside a transaction); `listAudit(db, {limit?: number = 200}): Promise<Array<{id, at: string(ISO), actor_name, action, barber_id, booking_id, summary}>>` newest first; route `GET /api/clerk/history?limit=` (1..500) returning `{history: [...]}`, clerk and admin only.
- Table: `audit_log(id SERIAL PK, at TIMESTAMPTZ default now(), actor_staff_id INTEGER NULL REFERENCES staff(id) ON DELETE SET NULL, actor_name TEXT NOT NULL, action TEXT NOT NULL, barber_id INTEGER NULL, booking_id INTEGER NULL, summary TEXT NOT NULL)`.

- [ ] **Step 1:** In `test/clerk-control.test.js` set up the file like `test/staff.test.js` (startTestEnv, cookies for kojo/yaw/clerk/admin, `as` helper, `book()` helper creating a Tue 2030-01-08 09:00 Haircut for Kojo). Add test `'history is clerk/admin only, newest first, limit validated'`: insert two rows via `recordAudit(env.pool, {id: null, name: 'Test'}, ...)`; assert clerk gets both newest first, admin 200, barber 403, anonymous 401, `?limit=0` and `?limit=501` give 400, `?limit=1` returns one row.
- [ ] **Step 2:** Run `PG_BIN=/usr/bin node --test test/clerk-control.test.js`; expect FAIL (module missing).
- [ ] **Step 3:** Add the table to `schema.sql`; implement `audit.js`; add the history route in `clerk.js`.
- [ ] **Step 4:** Run the same command; expect PASS.

### Task 2: Booking write service and public booking path

**Files:** Create `src/services/booking-write.js`; Modify `src/services/availability.js`, `src/services/bookings.js`, `src/services/catalog.js`, `src/services/alerts/index.js`, `src/routes/bookings.js`, `src/routes/admin.js` (setting only); Test `test/clerk-control.test.js`, `test/booking.test.js`, `test/alerts.test.js`

**Interfaces:**
- Produces: `slotsFor(db, barber, durationMin, date, now, {excludeBookingId?} = {})`; `getBookingMode(db): Promise<'clerk'|'auto'>` (setting `booking_mode`, default `clerk`); `barberAlertPhone(db, barberId): Promise<string|null>` (moved from routes/bookings.js); `placeBooking(db, {barberId, serviceId, date, startMin, name, phone, now, status: 'requested'|'confirmed'}): Promise<row & {customer_token}>` (row shape of `BOOKING_SELECT`; locks the barber row; throws `walkinChairError`, 409 `slot_unavailable`); `moveBooking(db, bookingId, {barberId?, date?, startMin, now}): Promise<{before: row, after: row}>` (locks both barbers in ascending id order then the booking; recomputes `duration_min` via `serviceDuration(service, newBarber)` using the service row even if inactive; keeps price and status; throws 404 for an inactive target barber, 409 `slot_unavailable`, 409 `invalid_state` unless status is `requested` or `confirmed`).
- New alert templates (in `TEMPLATES`): `booking_forwarded` (to barber: `New booking: ${customer} for ${service} on ${date} at ${time}.`), `booking_rescheduled` (to customer: new barber, date, time, arrive_by), `booking_removed` (to barber: `${customer}'s booking on ${date} at ${time} was moved or cancelled by the shop.`), `booking_cancelled_by_shop` (to customer, includes reason when present). `booking_declined` gains ` Reason: ${v.reason}` when `v.reason` is set. `alertVars` gains `reason`.
- Setting `booking_mode` added to `SETTING_RULES` in admin.js: `V.oneOf(v, 'booking_mode', ['clerk','auto'])`.

- [ ] **Step 1:** Tests (clerk-control): (a) `'public booking in clerk mode: status requested, barber not alerted, event reaches clerk not barber'` (use two SSE-style checks like staff.test.js line ~632; or assert `alerts_log` has no `booking_forwarded`/`booking_requested` rows); (b) `'auto mode confirms at once, alerts customer (booking_confirmed) and barber (booking_forwarded)'` after admin `PUT /api/admin/settings {booking_mode:'auto'}`; (c) `'auto mode does not touch bookings already requested'`; (d) `'customer cancel of a requested booking alerts nobody; of a confirmed one alerts the barber'`; (e) `'moveBooking'`-level behaviour is tested via Task 3 routes. Update `test/booking.test.js` lines ~198-204 (it expects a `booking_requested` alert and event to the barber) to the new behaviour; update `test/alerts.test.js` template list (line ~38) to include the new templates.
- [ ] **Step 2:** Run `PG_BIN=/usr/bin node --test test/clerk-control.test.js test/booking.test.js test/alerts.test.js`; expect the new tests FAIL.
- [ ] **Step 3:** Implement the interfaces above. `POST /api/bookings` now calls `placeBooking` with status from `getBookingMode`. After commit: clerk mode publishes `booking_requested` with `{barberId: null}`; auto mode alerts customer `booking_confirmed` and barber `booking_forwarded` and publishes `booking_forwarded` with `{barberId}`. Public cancel alerts the barber (`booking_cancelled`) only if the cancelled booking was `confirmed`; always publish `booking_updated` and `queue_changed` (barberId null when it was `requested`). Record audit lines (`booking_created` by actor `{id: null, name: customer name}`, `booking_cancelled_by_customer`) in the same transaction.
- [ ] **Step 4:** Run the command from Step 2 plus `test/slots.test.js`; expect PASS.

### Task 3: Clerk booking control routes (and barber loses confirm/decline)

**Files:** Create `src/routes/clerk-bookings.js`; Modify `src/routes/clerk.js` (mount with `r.use(createClerkBookingsRouter(ctx))`), `src/routes/barber.js`; Test `test/clerk-control.test.js`, `test/staff.test.js`

**Interfaces** (all under `/api/clerk`, clerk and admin; each returns `{booking}` with `customer: {name, phone}` like barber routes did unless noted):
- `GET /incoming` -> `{incoming: [...]}` status `requested`, date >= today, ordered date, start_min, id.
- `GET /bookings?date=YYYY-MM-DD` (default today) -> `{date, bookings: [...]}` all statuses, all active barbers, ordered barber, start_min.
- `POST /bookings` body `{barber_id, service_id, date, start_min, name, phone}` -> 201, status `confirmed` via `placeBooking`; uses `assertBookableDate`.
- `POST /bookings/:id/confirm` `requested -> confirmed`; alerts customer `booking_confirmed` and barber `booking_forwarded`; publishes `booking_forwarded` (barberId), `booking_updated`, `queue_changed`.
- `POST /bookings/:id/reschedule` body `{barber_id?, date?, start_min}` via `moveBooking`; if status was `confirmed`: alert customer `booking_rescheduled`, alert new barber `booking_forwarded`, and old barber `booking_removed` when the barber changed; if `requested`: no alerts. Publishes events for both barbers.
- `POST /bookings/:id/decline` body `{reason?}` (max 120) `requested -> declined`, alerts customer `booking_declined` with reason; barber not alerted.
- `POST /bookings/:id/cancel` body `{reason?}` `requested|confirmed -> cancelled`; customer `booking_cancelled_by_shop`; barber `booking_removed` only if it was `confirmed`.
- Every route records an audit line with a readable summary built from names and `fmtTime`, e.g. `Ama moved Kofi's 3:00 PM to Yaw, 2:40 PM`, inside the transaction. Existing `POST /bookings/:id/status` is unchanged.
- Barber side: delete `POST /api/barber/bookings/:id/confirm|decline` and `GET /api/barber/requests`; `GET /api/barber/bookings` excludes statuses `requested` and `declined`.

- [ ] **Step 1:** Tests in clerk-control: incoming lists a request and not a confirmed one; confirm sends the two alerts and a second confirm is 409 with no extra `alerts_log` rows (Review Focus 1); confirm by a barber is 403; reschedule happy path to another barber changes `barber_id`, `start_min`, duration; reschedule within its own old slot succeeds, onto another booking's slot is 409 and unchanged (Review Focus 2); reschedule to an inactive barber is 404 (Review Focus 5); decline with reason stores status and alert text contains the reason; cancel of a requested booking sends no `booking_removed`; clerk create books a phone-in as `confirmed` and a taken slot is 409; `GET /bookings` returns every status; barber `GET /bookings` hides requested; barber confirm URL now 404; audit rows exist for each action with expected summary. Update `test/staff.test.js`: replace every barber `/confirm` and `/decline` call (around lines 181-231, 338, 455, 475, 588) with the clerk equivalent (add a helper `confirmAsClerk(id)`), delete the barber "requests" and barber decide tests that no longer apply, and change the SSE test near line 632 to expect `booking_forwarded` after clerk confirm reaches Kojo and not Yaw, and `booking_requested` at creation reaching the clerk but not Kojo.
- [ ] **Step 2:** Run `PG_BIN=/usr/bin node --test test/clerk-control.test.js test/staff.test.js`; expect FAIL.
- [ ] **Step 3:** Implement routes and the barber-side removals.
- [ ] **Step 4:** Run the same command; expect PASS.

### Task 4: Barber schedule service, clerk barber routes, barber permission flags

**Files:** Create `src/services/barber-schedule.js`, `src/routes/clerk-barbers.js`; Modify `src/schema.sql`, `src/routes/barber.js`, `src/routes/clerk.js` (mount); Test `test/clerk-control.test.js`, `test/staff.test.js`

**Interfaces:**
- Schema: `ALTER TABLE barbers ADD COLUMN IF NOT EXISTS can_edit_profile BOOLEAN NOT NULL DEFAULT TRUE`, same for `can_edit_portfolio` (TRUE) and `can_edit_hours` (FALSE).
- Produces in `barber-schedule.js`: `parseHours(input)` (moved from barber.js; re-export from barber.js if any test imports it), `replaceHours(pool, barberId, rows): Promise<rows>`, `addTimeOff(pool, barberId, {date, reason}, now): Promise<{time_off, open_bookings_that_day}>`, `removeTimeOff(pool, barberId, id): Promise<void>` (404 if not that barber's), `updateCutSettings(pool, barberId, {avg_cut_min?, buffer_min?}): Promise<void>`. These contain the logic now inline in barber.js, behaviour unchanged.
- Clerk routes (`/api/clerk`): `GET /barbers` -> `{barbers: [{id, display_name, avg_cut_min, buffer_min, is_walkin_chair, hours: [{weekday,start_min,end_min,start_label,end_label}], time_off: [{id,date,reason}], permissions: {profile, portfolio, hours}}]}` active barbers; `PUT /barbers/:id/settings` `{avg_cut_min?, buffer_min?}` (same ranges as the barber profile route); `PUT /barbers/:id/hours` `{hours}`; `POST /barbers/:id/time-off` `{date, reason}` -> 201 with `open_bookings_that_day`; `DELETE /barbers/:id/time-off/:tid`. Each audits (`Ama changed Kofi's hours`, etc.) and publishes `queue_changed` with the barber id.
- Barber routes: `GET /api/barber/profile` adds `permissions: {profile, portfolio, hours}`. `PUT /profile`: fields `display_name, specialty, bio, public_phone` need `can_edit_profile`; `avg_cut_min, buffer_min` need `can_edit_hours`; if any supplied field is not permitted respond 403 `not_allowed` and save nothing. `PUT /hours`, `POST /time-off`, `DELETE /time-off/:id` need `can_edit_hours`; `POST/DELETE /portfolio` need `can_edit_portfolio`. Flags are read from the database on every request. A barber's allowed edits also write audit lines (`Kojo updated his profile`, `Kojo added a photo`).

- [ ] **Step 1:** Tests: clerk sets Yaw's hours and Yaw's slots (`GET /api/barbers/:id/slots` or whatever `test/booking.test.js` uses) change; time-off add returns `open_bookings_that_day`; barber (defaults) gets 403 on hours and time-off, 200 on profile bio and photo upload; mixed body `{bio, avg_cut_min}` is 403 and bio unchanged (Review Focus 4); after admin flips flags (Task 6 route; for this task set the column directly with SQL) the barber can edit hours; barber `GET /profile` shows permissions; the existing barber hours/time-off tests (`test/staff.test.js` ~237-292) first set `can_edit_hours` true by SQL in a `before` block so they still prove the unchanged behaviour; audit rows written.
- [ ] **Step 2:** Run `PG_BIN=/usr/bin node --test test/clerk-control.test.js test/staff.test.js`; expect FAIL.
- [ ] **Step 3:** Implement; make `barber.js` and `clerk-barbers.js` both call the service.
- [ ] **Step 4:** Run the same command; expect PASS.

### Task 5: Queue actions in the history

**Files:** Modify `src/routes/clerk.js`; Test `test/clerk-control.test.js`

- [ ] **Step 1:** Test `'walk-in, next, booking status and walk-in status moves each write a history line'`: perform each action as the clerk and assert `GET /api/clerk/history` gains one row per action with `action` values `walkin_added`, `queue_next`, `booking_status`, `walkin_status`.
- [ ] **Step 2:** Run it; expect FAIL.
- [ ] **Step 3:** Call `recordAudit` inside the existing transactions of those four handlers (summaries like `Ama pressed Next for Kojo: finished Kofi, now Yaw`).
- [ ] **Step 4:** Run `PG_BIN=/usr/bin npm test`; expect all tests pass.

### Task 6: Admin controls

**Files:** Modify `src/routes/admin.js`; Test `test/clerk-control.test.js`, `test/staff.test.js`

**Interfaces:**
- `PUT /api/admin/barbers/:id/permissions` body `{can_edit_profile?, can_edit_portfolio?, can_edit_hours?}` (booleans via `V.bool`, at least one) -> `{barber: {id, permissions}}`; 404 for unknown barber; audited.
- `staffView(...).barber` gains `permissions: {profile, portfolio, hours}`; `STAFF_SELECT` selects the three flags.
- `PUT /api/admin/staff/:id` with `active` and `PUT /api/admin/settings` write audit lines (`Admin switched Yaw's account off`, `Admin set booking mode to auto`). Deactivating a barber account must still end his session at once (existing behaviour; add an assertion).

- [ ] **Step 1:** Tests: admin toggles `can_edit_hours` on Kojo, Kojo can then PUT hours, Yaw cannot; clerk gets 403 on the permissions route; `GET /api/admin/staff` shows permissions; deactivated barber's cookie gets 401 on next call; settings change to `booking_mode: 'bogus'` is 400; audit lines exist.
- [ ] **Step 2:** Run `PG_BIN=/usr/bin node --test test/clerk-control.test.js test/staff.test.js`; expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `PG_BIN=/usr/bin npm test`; expect all pass (131 original minus removed barber-decide tests plus new).

### Task 7: Front end: API client, live events, reduced barber screen

**Files:** Modify `public/js/staff/api.js`, `live.js`, `barber.js`, `main.js`, `public/css/staff.css`

**Interfaces:**
- `staff` object in api.js gains: `incoming()`, `dayBookings(date)`, `createBooking(body)`, `confirmBooking(id)`, `rescheduleBooking(id, {barber_id, date, start_min})`, `declineBooking(id, reason)`, `cancelBooking(id, reason)`, `clerkBarbers()`, `saveBarberSettings(id, body)`, `saveBarberHours(id, hours)`, `addBarberTimeOff(id, date, reason)`, `removeBarberTimeOff(id, tid)`, `history()`, `setPermissions(barberId, body)`, `adminStaff()`, `setStaffActive(id, active)`, `settings()`, `saveSettings(body)`, plus `slots(barberId, serviceId, date)` and `services()` reusing the public catalog endpoints. Remove `confirm`, `decline`, `requests`, `saveHours`, `addTimeOff`, `removeTimeOff` from the barber section.
- `connectLive` listens for `booking_forwarded` as well.
- Barber screen tabs become Schedule (day navigation using `staff.bookings(date)`, read only, call/WhatsApp links kept, toast and refresh on `booking_forwarded`), Profile (fields disabled with a short note when `permissions.profile` / `permissions.hours` is false), Photos (upload/delete controls hidden with a note when `permissions.portfolio` is false). Move `hoursPanel` and `timeOffPanel` out of barber.js unchanged except that they take a `barberId` and the new clerk api calls (used in Task 9).

- [ ] **Step 1:** Make the changes. Barber screen must show no Confirm/Decline anywhere.
- [ ] **Step 2:** Run `node --check` on each changed JS file and load `/staff/barber` as Kojo in the Task 10 browser check; expect no console errors (verified in Task 10).

### Task 8: Front end: clerk desk (Queue, Incoming, Day)

**Files:** Create `public/js/staff/clerk-desk.js`; Modify `public/js/staff/clerk.js` (export the existing board as `queuePanel`), `main.js`, `staff.css`

**Interfaces:**
- `clerkView(root, ctx)` in clerk-desk.js renders tabs `Queue | Incoming (N) | Day | Barbers | History` plus `Admin` when `user.role === 'admin'`; Queue is the existing board; the Incoming tab label shows the pending count and updates live.
- Incoming: one card per request (customer, phone, barber, service, date/time, how long ago) with buttons Confirm, Change time or barber (inline form: barber select, date, slot buttons from `staff.slots`), Decline (asks reason, `confirmButton` pattern).
- Day: date picker (default today), list of all bookings per barber with status chips; Change and Cancel on `requested`/`confirmed` rows; a "New booking" form (name, phone, barber, service, date, slot) calling `staff.createBooking`.
- Errors from 409 `slot_unavailable` show inline and refresh the slot list.

- [ ] **Step 1:** Implement; reuse styles from the existing board/forms. Keep each tab in its own function inside the file or its own small file if the file passes about 300 lines.
- [ ] **Step 2:** `node --check` each file; behaviour is verified in Task 10.

### Task 9: Front end: Barbers, History, Admin tabs

**Files:** Create `public/js/staff/clerk-barbers.js`, `history.js`, `admin.js`; Modify `main.js` (route `/staff/admin` now renders the clerk desk's Admin tab or redirects to `/staff/clerk`; remove `adminNote`), `staff.css`

- Barbers tab: per barber a card with cut time and buffer inputs (save), the moved hours editor, and the moved time-off editor (shows the `open_bookings_that_day` warning after adding).
- History tab: list newest first (time, who, summary) from `staff.history()`, refreshes on any live event.
- Admin tab (admin only): per barber toggles for the three permissions (labelled "Can edit profile", "Can edit photos", "Can edit hours and time off") and an Account on/off button for each staff member using `confirmButton`; a `Booking mode` select (`Clerk confirms` / `Auto confirm`) saved with `staff.saveSettings({booking_mode})`.

- [ ] **Step 1:** Implement.
- [ ] **Step 2:** `node --check`; verified in Task 10.

### Task 10: Browser check, docs, zip

**Files:** Create `test/ui/clerk-control.check.mjs` (not matched by the `*.test.js` glob; uses the sandbox Playwright, no new dependency); Modify `API.md`, `STATUS.md`, `README.md`, `SPEC.md`

- [ ] **Step 1:** Write the check script: start the app against a temp Postgres (same approach as `test/helpers.js`), then with Chromium: customer books; clerk sees it in Incoming, changes the time, confirms; barber's Schedule shows it with a toast and has no Confirm/Decline and a disabled hours area; clerk adds time off in Barbers; admin flips `can_edit_hours` and the barber's profile fields enable; admin sets Auto confirm and a new booking appears confirmed; History lists each step; no console errors; no sideways scroll at 390 px for the barber and clerk screens. Print one line per check.
- [ ] **Step 2:** Run it; expect every check to pass. Fix whatever fails (re-run the relevant `npm test` slice for backend fixes).
- [ ] **Step 3:** Update `API.md` (new clerk/admin endpoints, removed barber endpoints, new events and templates), `STATUS.md` (sprint 4b done, what is not verified), `README.md` and `SPEC.md` roles section.
- [ ] **Step 4:** Run `PG_BIN=/usr/bin npm test`; expect all pass. Build `barber-app-clerk-control.zip` from the folder excluding `node_modules`, and send it.
