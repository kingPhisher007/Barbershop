# Barber app API

**Many shops, one site.** Every path below is inside one shop: `https://<site>/<shop>/api/...`, pages at `/<shop>/` and `/<shop>/staff/`. Sessions, tokens and ids from one shop mean nothing in another. An unknown shop is 404 `not_found`; a switched-off shop is 503 `shop_off`. Owner routes are at the end.

JSON over HTTP. Base path `/api`. Times are minutes since local midnight (Africa/Accra, UTC+0, no DST); dates are `YYYY-MM-DD`; money is integer pesewas (`price_label` is for display). Every error is:

```json
{ "error": { "code": "validation_error", "message": "barber_id is required", "field": "barber_id" } }
```

`field` appears on validation errors. Codes: `validation_error` 400, `invalid_json` 400, `unauthorized` 401, `forbidden` / `csrf_required` 403, `not_found` 404, `slot_unavailable` 409, `walkin_chair_not_bookable` 409, `invalid_state` 409, `conflict` 409, `payload_too_large` 413, `rate_limited` 429, `internal_error` 500. Staff routes add: `wrong_password` 403, `login_taken`, `no_walkin_chair`, `stale_queue`, `chair_occupied`, `has_open_bookings`, `portfolio_full`, `cannot_deactivate_self`, `last_admin` (all 409), `unsupported_media` 415, `file_too_large` 413, `upload_error` 400.

Phones: `+233XXXXXXXXX` or `0XXXXXXXXX` (spaces/dashes ignored), stored and alerted as `+233XXXXXXXXX`.

Customers have no password. `POST /api/bookings` returns a `customer_token` (keep it in localStorage, send as `X-Customer-Token`) and a `manage_token` per booking (use in the status link `/b/<manage_token>`; it is a 16-character secret).

Staff auth (cookie, CSRF header) is documented in the Staff routes section.

---

## Public routes (Stage A)

### GET /api/health
```json
{ "status": "ok", "db": true, "time": "2026-12-10T09:22:14.613Z" }
```
503 `{ "status": "degraded", "db": false, ... }` if the database is down.

### GET /api/shop
```json
{ "name": "The Barber Shop", "address": "Accra, Ghana", "phone": "+233200000000", "currency": "GHS",
  "timezone": "Africa/Accra", "booking_window_days": 30, "arrive_early_min": 5, "messages": false }
```
`messages`: whether customers really get SMS or WhatsApp. Screens promise a message only when it is true.

### GET /api/barbers
Active barbers in display order. `next_free_today` is the label of the first available slot today for an average cut, or `null` (none left, or walk-in chair).
```json
{ "barbers": [
  { "id": 1, "display_name": "Kojo Mensah", "initials": "KM", "specialty": "Fades & tapers",
    "avg_cut_min": 35, "is_walkin_chair": false, "next_free_today": "9:35 AM", "portfolio_count": 0 },
  { "id": 4, "display_name": "Sam", "initials": "S", "specialty": "Walk-in chair",
    "avg_cut_min": 30, "is_walkin_chair": true, "next_free_today": null, "portfolio_count": 0 } ] }
```
The UI should not offer booking for `is_walkin_chair: true`.

### GET /api/barbers/:id
```json
{ "barber": { "id": 1, "display_name": "Kojo Mensah", "initials": "KM", "specialty": "Fades & tapers", "bio": "",
              "avg_cut_min": 35, "buffer_min": 5, "public_phone": "+233200000001", "is_walkin_chair": false },
  "portfolio": [ { "id": 3, "url": "/uploads/9f1c...jpg", "caption": "Skin fade" } ],
  "hours": [ { "weekday": 1, "start_min": 540, "end_min": 1080, "start_label": "9:00 AM", "end_label": "6:00 PM" } ] }
```
`weekday`: 0 = Sunday. A weekday with no rows is closed. 404 for unknown/inactive, 400 for non-numeric id.

### GET /api/services?barber_id=
With `barber_id`, `duration_min` is computed for that barber (`avg` = barber average, `avg_plus` = average + `extra_min`, `fixed` = minutes). Without it, `duration_min` is `null` for `avg` and `avg_plus` services.
```json
{ "services": [
  { "id": 1, "name": "Haircut", "kind": "avg", "duration_min": 35, "extra_min": 0, "price_pesewas": 4000, "price_label": "GH₵40.00" },
  { "id": 2, "name": "Haircut + beard", "kind": "avg_plus", "duration_min": 50, "extra_min": 15, "price_pesewas": 6000, "price_label": "GH₵60.00" },
  { "id": 3, "name": "Beard trim", "kind": "fixed", "duration_min": 20, "extra_min": 0, "price_pesewas": 2500, "price_label": "GH₵25.00" } ] }
```

### GET /api/barbers/:id/slots?date=YYYY-MM-DD&service_id=N
Both query params required. `date` must be today .. today + `booking_window_days`. Slots step by the barber's average cut plus the gap (`buffer_min`), so neighbouring slots can both be booked; unavailable slots (taken, buffer-blocked, in the past, within 10 minutes of now) stay in the list with `available: false` so the UI can strike them through. Closed day or time off gives `slots: []`.
```json
{ "barber_id": 1, "service_id": 1, "date": "2026-12-12", "duration_min": 35, "step_min": 40,
  "slots": [ { "start_min": 540, "end_min": 575, "label": "9:00 AM", "available": false },
             { "start_min": 575, "end_min": 610, "label": "9:35 AM", "available": false },
             { "start_min": 610, "end_min": 645, "label": "10:10 AM", "available": true } ] }
```
Errors: 400 bad/missing params or date out of range, 404 unknown barber/service, 409 `walkin_chair_not_bookable`.

### POST /api/bookings
Rate limited (default 20 per 15 min per IP, 429 `rate_limited`).
```json
{ "barber_id": 1, "service_id": 1, "date": "2026-12-12", "start_min": 540, "name": "Ama Owusu", "phone": "0241234567" }
```
201:
```json
{ "booking": { "id": 1, "status": "requested", "date": "2026-12-12", "start_min": 540, "start_label": "9:00 AM",
               "end_min": 575, "end_label": "9:35 AM", "duration_min": 35, "price_pesewas": 4000, "price_label": "GH₵40.00",
               "barber": { "id": 1, "display_name": "Kojo Mensah", "initials": "KM" },
               "service": { "id": 1, "name": "Haircut" }, "customer": { "name": "Ama Owusu" },
               "created_at": "2026-12-10T09:22:22.620Z" },
  "manage_token": "9c66f3...1fc0", "customer_token": "4c19fd...239a" }
```
Customer is upserted by phone (name updates). `customer_token` is returned for a new phone number, or when the request carries that customer's own `X-Customer-Token`; otherwise it is `null`, because knowing a phone number must not open someone's bookings. One number can hold 5 upcoming online bookings (409 `too_many_bookings`). The clerk and admin get a live `booking_requested` event; the barber hears once the clerk confirms.

Errors: 400 `validation_error` (with `field`), 404 unknown barber/service, 409 `slot_unavailable` (taken, overlapping, off-grid, outside hours, closed, time off, too soon today; pick another slot and refetch slots), 409 `walkin_chair_not_bookable`:
```json
{ "error": { "code": "walkin_chair_not_bookable", "message": "This chair is for walk-ins only and cannot be booked online" } }
```
Concurrent requests for one slot: exactly one 201, the others 409 `slot_unavailable`.

### GET /api/bookings/:manage_token
```json
{ "booking": { "id": 1, "status": "confirmed", "date": "2026-12-12", "start_min": 540, "start_label": "9:00 AM",
               "end_min": 575, "end_label": "9:35 AM", "duration_min": 35, "price_pesewas": 4000, "price_label": "GH₵40.00",
               "barber": { "id": 1, "display_name": "Kojo Mensah", "initials": "KM" },
               "service": { "id": 1, "name": "Haircut" }, "customer": { "name": "Ama Owusu" }, "created_at": "...",
               "arrive_by_min": 535, "arrive_by": "8:55 AM", "estimated_done_min": 575, "estimated_done": "9:35 AM",
               "ahead": 2, "est_wait_min": 70 } }
```
Statuses: `requested | confirmed | declined | cancelled | in_chair | done | no_show`. `ahead` / `est_wait_min` are numbers only for today's `requested`/`confirmed` bookings (people in the chair + confirmed bookings and waiting walk-ins ordered before this one; wait = ahead x barber average cut); otherwise `null`. Poll or use the live events. 404 for unknown/malformed token.

### POST /api/bookings/:manage_token/cancel
No body. Allowed for `requested` and `confirmed`. 200 `{ "booking": { ... status: "cancelled" } }`. 409 `invalid_state` otherwise (already cancelled, in chair, done...), 404 unknown token. The barber is alerted and gets `booking_updated`.

### GET /api/me/recommendation
Header `X-Customer-Token: <customer_token>`.
```json
{ "barber_id": 1, "reason": "last_visit" }
```
`last_visit` = barber of the most recent `done` booking; else `most_booked` = barber with the most bookings that are not declined/cancelled/no_show (ties: most recent); else `{ "barber_id": null, "reason": null }`. Missing or unknown token also returns the null form. Inactive barbers and the walk-in chair are never recommended.

### GET /api/me/bookings
Header `X-Customer-Token` required (401 `unauthorized` otherwise). Newest first, max 50, each with its `manage_token`.
```json
{ "customer": { "name": "Ama Owusu" }, "bookings": [ { "id": 1, "status": "requested", "...": "same shape as above", "manage_token": "9c66f3...1fc0" } ] }
```

---

## Static files
Scripts, styles and icons come from `public/`. Other non-`/api` GET requests get the customer page, or the staff page under `/staff` (`src/pages/`). Photos at `/uploads/<name>` come from the database. Unknown `/api/*` routes return JSON 404.

---

## Staff routes

### Sessions and the CSRF header
`POST /api/auth/login` sets an `httpOnly`, `SameSite=Lax` cookie (`Secure` in production) holding a 12 hour JWT. The browser sends it automatically (use `fetch(..., { credentials: 'same-origin' })`). **Every non-GET staff request must also send the header `X-Requested-With: barber-app`**, otherwise 403 `csrf_required`. Login itself does not need it.

Every request re-checks the account in the database, so deactivating a user or changing their password ends their sessions at once (401). Roles: `barber` sees only their own bookings and profile; `clerk` runs the queue; `admin` can do everything a clerk can plus the admin routes. A route used by the wrong role is 403; no cookie is 401.

### POST /api/auth/login
Rate limited by client and by login name (failed attempts only; default 10 per 15 min, then 429 `rate_limited`). `login` is case-insensitive.
```json
{ "login": "kojo", "password": "..." }
```
200:
```json
{ "user": { "id": 5, "login": "kojo", "name": "Kojo Mensah", "role": "barber", "barber_id": 1 } }
```
`barber_id` is `null` for clerks and admins. Wrong password, unknown login and deactivated account all give the same 401 `invalid_credentials`.

### POST /api/auth/logout
Clears the cookie. 200 `{ "ok": true }`.

### GET /api/auth/me
200 `{ "user": { ...as above } }`, or 401. Call it on page load to decide which screen to show.

### POST /api/auth/change-password
```json
{ "current_password": "...", "new_password": "at least 10 chars" }
```
200 `{ "ok": true }` and a fresh cookie for this browser; every other session of the account is signed out. 403 `wrong_password`, 400 if the new password is under 10 characters, over 72 bytes, or equal to the old one.

---

### Barber (role `barber`)

#### GET /api/barber/bookings?date=YYYY-MM-DD
Defaults to today. This barber's schedule for the day: only bookings the clerk has settled (`confirmed`, `in_chair`, `done`, `no_show`, `cancelled`). Requests waiting for the clerk, and declined ones, are not shown. Ordered by time, with the customer's phone.
```json
{ "date": "2026-12-12", "bookings": [
  { "id": 7, "status": "confirmed", "start_min": 540, "start_label": "9:00 AM", "end_label": "9:35 AM", "duration_min": 35,
    "price_pesewas": 4000, "price_label": "GH₵40.00", "service": { "id": 1, "name": "Haircut" },
    "customer": { "name": "Ama Owusu", "phone": "+233241234567" }, "...": "..." } ] }
```
**Removed in the clerk-control change:** `GET /api/barber/requests` and `POST /api/barber/bookings/:id/confirm|decline` (now 404). The clerk answers requests, see below.

#### GET /api/barber/profile
Also returns `"permissions": { "profile": true, "portfolio": true, "hours": false }`: what the clerk or admin lets this barber change. Defaults: profile and photos yes, hours/time off/cut time no.
```json
{ "barber": { "id": 1, "display_name": "Kojo Mensah", "initials": "KM", "specialty": "Fades & tapers", "bio": "",
              "avg_cut_min": 35, "buffer_min": 5, "public_phone": "+233200000001", "is_walkin_chair": false },
  "portfolio": [ { "id": 3, "url": "/uploads/9f1c...jpg", "caption": "Skin fade" } ],
  "hours": [ { "weekday": 1, "start_min": 540, "end_min": 1080, "start_label": "9:00 AM", "end_label": "6:00 PM" } ],
  "time_off": [ { "id": 2, "date": "2026-12-25", "reason": "Christmas" } ] }
```

#### PUT /api/barber/profile
Fields `display_name, specialty, bio, public_phone` need the `profile` permission; `avg_cut_min, buffer_min` need `hours`. If any supplied field is not allowed the whole request is 403 `not_allowed` and nothing is saved. Every edit writes a history line.
Any of `display_name` (2-60), `specialty` (max 80), `bio` (max 600), `avg_cut_min` (10-120), `buffer_min` (0-30), `public_phone` (phone, or `""`/`null` to clear). Unknown fields (e.g. `is_walkin_chair`) are 400. Returns the full profile. A new `avg_cut_min` changes the slot grid for new bookings immediately; existing bookings keep their duration.

#### PUT /api/barber/hours
Needs the `hours` permission, else 403 `not_allowed`. The clerk normally does this (`PUT /api/clerk/barbers/:id/hours`).
Replaces the whole week. An empty array closes every day. Ranges on one weekday may not overlap.
```json
{ "hours": [ { "weekday": 1, "start_min": 540, "end_min": 780 }, { "weekday": 1, "start_min": 840, "end_min": 1020 } ] }
```
Returns `{ "hours": [...] }` with labels. Nothing changes if any range is invalid.

#### GET /api/barber/time-off, POST /api/barber/time-off, DELETE /api/barber/time-off/:id
GET is always allowed. POST and DELETE need the `hours` permission, else 403 `not_allowed`.
POST `{ "date": "2026-12-25", "reason": "Christmas" }` (today or later) returns 201 `{ "time_off": {...}, "open_bookings_that_day": 1 }`. The day shows no slots from then on, but existing bookings are not cancelled: the barber decides what to do with them.

#### POST /api/barber/portfolio
Needs the `portfolio` permission (also for DELETE below), else 403 `not_allowed`.
`multipart/form-data` with the file in field `image` and optional text field `caption` (max 100). JPEG, PNG or WebP only, 2 MB max (the page shrinks photos first), at most 24 photos. The file type is read from the file's own bytes (filename and declared type are ignored) and saved under a random name.
201 `{ "photo": { "id": 3, "url": "/uploads/9f1c...png", "caption": "Skin fade" } }`. 415 `unsupported_media`, 413 `file_too_large`, 409 `portfolio_full`.

#### DELETE /api/barber/portfolio/:id
Removes the row and the file. Another barber's photo is 404.

---

### Clerk (role `clerk` or `admin`)

A queue entry is `{ "kind": "booking" | "walkin", "id", "name", "phone", "status", "key_min", ... }`. The waiting list is confirmed bookings (ordered by their booked time) and waiting walk-ins (ordered by arrival time). Bookings keep their time: a walk-in goes first only if an average cut would be over before the next booking starts. Each barber's view:
```json
{ "barber": { "id": 1, "display_name": "Kojo Mensah", "avg_cut_min": 35, "is_walkin_chair": false },
  "in_chair": [ { "kind": "booking", "id": 7, "name": "Ama Owusu", "phone": "+233241234567", "status": "in_chair", "key_min": 540, "start_label": "9:00 AM", "duration_min": 35 } ],
  "waiting":  [ { "kind": "walkin", "id": 2, "name": "Kwabena", "phone": null, "status": "waiting", "key_min": 545, "arrival_label": "9:05 AM" } ],
  "next_up": { "kind": "walkin", "id": 2, "...": "..." },
  "pending_requests": 1 }
```
`pending_requests` counts today's bookings still waiting in the clerk's Incoming list for this barber.

#### GET /api/clerk/board?date=
Defaults to today. `{ "date": "...", "barbers": [ <view per active barber, display order> ] }`.

#### POST /api/clerk/walkins
```json
{ "name": "Kwabena", "phone": "0249999999", "barber_id": 4 }
```
`phone` and `barber_id` are optional; no `barber_id` means the walk-in chair (409 `no_walkin_chair` if none is set). 201 `{ "walkin": {entry}, "position": 2, "queue": <view> }`.

#### POST /api/clerk/barbers/:id/next
The "next" button. Finishes whoever is in this barber's chair (marks `done`), moves the first waiting person into the chair, and sends "you're next" to the person after them (`alerted: false` if they have no phone or the message failed). Optional body `{ "expected_in_chair": { "kind": "booking", "id": 7 } }` (or `null` for an empty chair): if the chair is not as the clerk saw it, nothing changes and the answer is 409 `stale_queue`; send it from the UI to make double taps and two clerks safe.
```json
{ "completed": [ { "kind": "booking", "id": 7, "name": "Ama Owusu" } ],
  "now_in_chair": { "kind": "walkin", "id": 2, "name": "Kwabena" },
  "alerted_next": { "kind": "booking", "id": 8, "name": "Kofi", "alerted": true },
  "queue": <view> }
```

#### POST /api/clerk/bookings/:id/status
`{ "status": "in_chair" | "done" | "no_show" }`. Allowed: confirmed to `in_chair` (today only, and only if the chair is empty: 409 `chair_occupied`), `in_chair` to `done`, confirmed to `no_show`. Otherwise 409 `invalid_state`. Returns `{ "booking": { "id", "status", "barber_id", "date" } }`.

#### POST /api/clerk/walkins/:id/status
`{ "status": "in_chair" | "left" | "done" }`. `in_chair` from waiting (today only, chair must be empty: 409 `chair_occupied`), `left` from waiting or in chair, `done` from in chair. Returns `{ "walkin": { "id", "status", "barber_id", "date" } }`.

---

#### Clerk control over bookings
All clerk/admin only. A booking view is the usual booking object plus `customer: { name, phone }`. Every action writes a history line and alerts the people affected.

| route | what it does |
|---|---|
| `GET /api/clerk/incoming` | `{ incoming: [...] }` every `requested` booking from today on, oldest first |
| `GET /api/clerk/bookings?date=` | `{ date, bookings: [...] }` all statuses, all active barbers, ordered by barber then time |
| `POST /api/clerk/bookings` | book on a customer's behalf: `{ barber_id, service_id, date, start_min, name, phone }`. 201, status `confirmed`; customer gets `booking_confirmed`, barber gets `booking_forwarded`. 409 `slot_unavailable` |
| `POST /api/clerk/bookings/:id/confirm` | `requested` to `confirmed`. This is the "forward": customer `booking_confirmed`, barber `booking_forwarded` and a live `booking_forwarded` event. Otherwise 409 `invalid_state` |
| `POST /api/clerk/bookings/:id/reschedule` | `{ barber_id?, date?, start_min }` for a `requested` or `confirmed` booking. Duration is recomputed for the new barber, price is kept. A booking never clashes with its own old slot. 409 `slot_unavailable`, 404 inactive barber. If it was confirmed: customer `booking_rescheduled`; a new barber gets `booking_forwarded` and the old one `booking_removed`; the same barber gets `booking_moved` |
| `POST /api/clerk/bookings/:id/decline` | `{ reason? }` (max 120). `requested` to `declined`; customer alerted with the reason, barber never knew |
| `POST /api/clerk/bookings/:id/cancel` | `{ reason? }`. `requested` or `confirmed` to `cancelled`; customer `booking_cancelled_by_shop`; barber `booking_removed` only if it was confirmed |

#### Clerk control over barbers
| route | what it does |
|---|---|
| `GET /api/clerk/barbers` | each active barber: `id, display_name, avg_cut_min, buffer_min, is_walkin_chair, hours[], time_off[], permissions {profile, portfolio, hours}` |
| `PUT /api/clerk/barbers/:id/settings` | `{ avg_cut_min? (10-120), buffer_min? (0-30) }` |
| `PUT /api/clerk/barbers/:id/hours` | `{ hours: [{ weekday, start_min, end_min }] }` replaces the whole week |
| `POST /api/clerk/barbers/:id/time-off` | `{ date, reason? }` 201 with `open_bookings_that_day` (existing bookings are not cancelled) |
| `DELETE /api/clerk/barbers/:id/time-off/:tid` | reopen the day; 404 if not this barber's |

#### GET /api/clerk/history?limit=
`limit` 1-500 (default 200). `{ "history": [ { id, at (ISO), actor_name, action, barber_id, booking_id, summary } ] }`, newest first. Written for: customer bookings and cancels, every clerk booking action, barber schedule changes, a barber's own profile/photo edits, queue actions (walk-ins, Next, status moves), admin account/permission/settings/service changes.

---

### Admin (role `admin`)

#### GET /api/admin/staff, POST /api/admin/staff, PUT /api/admin/staff/:id
Staff view: `{ "id", "login", "name", "role", "phone", "active", "barber": { "id", "display_name", "is_walkin_chair", "avg_cut_min", "active" } | null }`. No password data is ever returned.

POST creates an account (and, for `role: "barber"`, the barber profile with the working-hours table empty, so the new barber is not bookable until they set their hours):
```json
{ "role": "barber", "name": "Nii Armah", "login": "nii", "phone": "0200000077", "password": "at least 10 chars",
  "specialty": "Locs", "avg_cut_min": 50 }
```
`display_name`, `specialty`, `bio`, `avg_cut_min`, `buffer_min` apply to barbers only. 201 `{ "staff": {...} }`; 409 `login_taken`.

PUT changes `name`, `phone`, `active`, or `password` (a reset: ends all that account's sessions). Role and login cannot change. Deactivating a barber removes them from the public site and clears the walk-in flag; you cannot deactivate yourself (409 `cannot_deactivate_self`) or the last active admin (409 `last_admin`).

#### GET /api/admin/services, POST /api/admin/services, PUT /api/admin/services/:id
```json
{ "name": "Shave", "kind": "fixed", "minutes": 25, "price_pesewas": 3500, "active": true }
```
`kind`: `avg`, `avg_plus` (barber average + `minutes`) or `fixed` (`minutes`, at least 5). Editing a service affects new bookings only: existing bookings keep their price and duration. Set `active: false` to hide one instead of deleting it.

#### GET /api/admin/settings, PUT /api/admin/settings
Allowed keys: `shop_name`, `address`, `phone`, `alert_phone` (gets a message for each new request; not public), `booking_window_days` (1-180), `arrive_early_min` (0-60), `booking_mode` (`clerk` default, or `auto`). With `auto` a new public booking is `confirmed` at once and both customer and barber are alerted; with `clerk` it waits in Incoming. Switching does not change bookings already waiting. Any other key is 400.

#### PUT /api/admin/barbers/:id/permissions
`{ can_edit_profile?, can_edit_portfolio?, can_edit_hours? }` (booleans, at least one) returns `{ barber: { id, permissions } }`. Takes effect on the barber's next request. `GET /api/admin/staff` shows `barber.permissions`. Switching an account off (`PUT /api/admin/staff/:id {active:false}`) signs that person out at once.

#### PUT /api/admin/barbers/:id/walkin-chair
`{ "enabled": true }` makes this barber the walk-in chair and removes the flag from whoever had it (only one chair can be the walk-in chair). 409 `has_open_bookings` if they have upcoming `requested`/`confirmed` bookings. `{ "enabled": false }` turns the flag off.

---

### GET /api/events (live updates, Server-Sent Events)
Any signed-in staff member. Use `new EventSource('/api/events')` (same-origin cookies are sent automatically). The server sends a `: ping` comment every 25 seconds and the browser reconnects by itself (`retry: 3000`). Events carry ids only, never customer details; refetch the board or bookings when one arrives.

| event | data | when |
|---|---|---|
| `booking_requested` | `{ "booking_id", "barber_id", "date", "start_min" }` | a customer booked and it waits for the clerk (clerk and admin only, never the barber) |
| `booking_forwarded` | same | the clerk confirmed, moved or created a booking, or auto mode confirmed it; the barber concerned hears it too |
| `booking_updated` | `{ "booking_id", "barber_id", "status" }` | confirmed, declined, cancelled, in chair, done, no show |
| `queue_changed` | `{ "barber_id", "date"? }` | anything that changes a queue, a profile or the walk-in chair |

A barber only receives events about bookings the clerk has settled for him and about his own chair; clerks and admins receive all events.

## Backup and restore (admin only)

| Method and path | What it does |
|---|---|
| `GET /api/admin/backup` | Streams `barber-backup-YYYY-MM-DD.jsonl.gz`: every table's rows plus the uploaded photos. Writes a history line (`backup_download`). |
| `GET /api/admin/backup/status` | `{last_backup_at, days_since, due, remind_after_days}`. `due` is true when there is no backup yet or the last is 7+ days old. |
| `POST /api/admin/restore` | Body: the raw backup file (any content type, up to 60 MB). **Replaces everything** in one transaction; a bad file changes nothing (400). Returns `{ok, counts, files}`. Writes `backup_restore`. |

File format (version 1): gzip of JSON lines. Line 1 `{"t":"meta","app":"barber","format":1,...}`; then `{"t":"row","table":...,"row":{...}}` parents first; then `{"t":"file","name":...,"b64":...}` per photo. A backup from an older schema restores (missing columns take their defaults); one from a newer format is refused. Add any new table to `TABLES` in `src/services/backup.js`; a test fails if you forget.

## Queue and timing rules (2026-12-20)

- `POST /api/clerk/barbers/:id/next` never calls a booking more than 30 minutes before its time, and only sends "you're next" to someone due when the current cut ends. If nobody is due the chair is left empty. Each board queue has `next_up_due`; to seat a customer who came early, set the booking to `in_chair`.
- `no_show` before the booked time is 409 `too_early`. Confirming a request whose time is over is 409 `time_passed`.
- A booking in the chair blocks time from when the customer sat down, not from the booked time.
- `est_wait_min` is never less than the time left until the booked start. `arrive_by` follows the `arrive_early_min` setting.
- `PUT /api/admin/staff/:id` with `active: false` on a barber also returns `open_bookings`, the upcoming bookings to move or cancel.

## Owner (`/owner/api`, outside any shop)

Sign in with `POST /owner/api/login` `{ "password" }` (the `OWNER_PASSWORD` setting; a 12-hour cookie, ended by changing the password). Changes need `X-Requested-With: barber-app`.

| Method and path | What it does |
|---|---|
| `GET /shops` | All shops with link, barbers, bookings in 30 days, failed messages in 7 days; and whether messages are on |
| `POST /shops` | `{ name, slug, phone?, address?, admin_name, admin_login }`. Creates an empty shop and its first admin. Returns the password once. 409 `slug_taken` |
| `PUT /shops/:id` | `{ active }`. Off: pages and API answer 503, data is kept |
| `POST /shops/:id/reset-admin` | `{ login }`. New password for an admin, ends their sessions |
| `GET /shops/:id/backup` | The shop's backup file, same format as the admin's |
| `POST /test-message` | `{ phone }`. Sends a real message through the configured provider and returns the result |
