# Barber app API

JSON over HTTP. Base path `/api`. Times are minutes since local midnight (Africa/Accra, UTC+0, no DST); dates are `YYYY-MM-DD`; money is integer pesewas (`price_label` is for display). Every error is:

```json
{ "error": { "code": "validation_error", "message": "barber_id is required", "field": "barber_id" } }
```

`field` appears on validation errors. Codes: `validation_error` 400, `invalid_json` 400, `unauthorized` 401, `forbidden` / `csrf_required` 403, `not_found` 404, `slot_unavailable` 409, `walkin_chair_not_bookable` 409, `invalid_state` 409, `conflict` 409, `payload_too_large` 413, `rate_limited` 429, `internal_error` 500. Staff routes add: `wrong_password` 403, `login_taken`, `no_walkin_chair`, `stale_queue`, `chair_occupied`, `has_open_bookings`, `portfolio_full`, `cannot_deactivate_self`, `last_admin` (all 409), `unsupported_media` 415, `file_too_large` 413, `upload_error` 400.

Phones: `+233XXXXXXXXX` or `0XXXXXXXXX` (spaces/dashes ignored), stored and alerted as `+233XXXXXXXXX`.

Customers have no password. `POST /api/bookings` returns a `customer_token` (keep it in localStorage, send as `X-Customer-Token`) and a `manage_token` per booking (use in the status link `/b/<manage_token>`; it is a 64-hex secret).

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
  "timezone": "Africa/Accra", "booking_window_days": 30, "arrive_early_min": 5 }
```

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
Both query params required. `date` must be today .. today + `booking_window_days`. Slots step by the barber's average cut; unavailable slots (taken, buffer-blocked, in the past, within 10 minutes of now) stay in the list with `available: false` so the UI can strike them through. Closed day or time off gives `slots: []`.
```json
{ "barber_id": 1, "service_id": 1, "date": "2026-12-12", "duration_min": 35, "step_min": 35,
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
Customer is upserted by phone (same phone keeps the same `customer_token`; name updates). The barber is alerted (WhatsApp/SMS) and gets a live `booking_requested` event.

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
`public/` is served at `/`; non-`/api`, non-`/uploads` GET requests fall back to `public/index.html`. `UPLOAD_DIR` is served at `/uploads`. Unknown `/api/*` routes return JSON 404.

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
Defaults to today. Only this barber's bookings, ordered by time, with the customer's phone.
```json
{ "date": "2026-12-12", "bookings": [
  { "id": 7, "status": "requested", "start_min": 540, "start_label": "9:00 AM", "end_label": "9:35 AM", "duration_min": 35,
    "price_pesewas": 4000, "price_label": "GH₵40.00", "service": { "id": 1, "name": "Haircut" },
    "customer": { "name": "Ama Owusu", "phone": "+233241234567" }, "...": "..." } ] }
```

#### GET /api/barber/requests
Every `requested` booking of this barber from today on (any date), oldest first, same booking shape as above. Used by the dashboard's "Requests" list.

#### POST /api/barber/bookings/:id/confirm  and  /decline
No body. Only a `requested` booking can be decided (409 `invalid_state` otherwise). The customer is alerted. Another barber's booking, or an unknown id, is 404. Returns `{ "booking": { ... } }`.

#### GET /api/barber/profile
```json
{ "barber": { "id": 1, "display_name": "Kojo Mensah", "initials": "KM", "specialty": "Fades & tapers", "bio": "",
              "avg_cut_min": 35, "buffer_min": 5, "public_phone": "+233200000001", "is_walkin_chair": false },
  "portfolio": [ { "id": 3, "url": "/uploads/9f1c...jpg", "caption": "Skin fade" } ],
  "hours": [ { "weekday": 1, "start_min": 540, "end_min": 1080, "start_label": "9:00 AM", "end_label": "6:00 PM" } ],
  "time_off": [ { "id": 2, "date": "2026-12-25", "reason": "Christmas" } ] }
```

#### PUT /api/barber/profile
Any of `display_name` (2-60), `specialty` (max 80), `bio` (max 600), `avg_cut_min` (10-120), `buffer_min` (0-30), `public_phone` (phone, or `""`/`null` to clear). Unknown fields (e.g. `is_walkin_chair`) are 400. Returns the full profile. A new `avg_cut_min` changes the slot grid for new bookings immediately; existing bookings keep their duration.

#### PUT /api/barber/hours
Replaces the whole week. An empty array closes every day. Ranges on one weekday may not overlap.
```json
{ "hours": [ { "weekday": 1, "start_min": 540, "end_min": 780 }, { "weekday": 1, "start_min": 840, "end_min": 1020 } ] }
```
Returns `{ "hours": [...] }` with labels. Nothing changes if any range is invalid.

#### GET /api/barber/time-off, POST /api/barber/time-off, DELETE /api/barber/time-off/:id
POST `{ "date": "2026-12-25", "reason": "Christmas" }` (today or later) returns 201 `{ "time_off": {...}, "open_bookings_that_day": 1 }`. The day shows no slots from then on, but existing bookings are not cancelled: the barber decides what to do with them.

#### POST /api/barber/portfolio
`multipart/form-data` with the file in field `image` and optional text field `caption` (max 100). JPEG, PNG or WebP only, 5 MB max, at most 24 photos. The file type is read from the file's own bytes (filename and declared type are ignored) and saved under a random name.
201 `{ "photo": { "id": 3, "url": "/uploads/9f1c...png", "caption": "Skin fade" } }`. 415 `unsupported_media`, 413 `file_too_large`, 409 `portfolio_full`.

#### DELETE /api/barber/portfolio/:id
Removes the row and the file. Another barber's photo is 404.

---

### Clerk (role `clerk` or `admin`)

A queue entry is `{ "kind": "booking" | "walkin", "id", "name", "phone", "status", "key_min", ... }`. The waiting list is confirmed bookings (ordered by their booked time) merged with waiting walk-ins (ordered by arrival time); on a tie a booking goes first. Each barber's view:
```json
{ "barber": { "id": 1, "display_name": "Kojo Mensah", "avg_cut_min": 35, "is_walkin_chair": false },
  "in_chair": [ { "kind": "booking", "id": 7, "name": "Ama Owusu", "phone": "+233241234567", "status": "in_chair", "key_min": 540, "start_label": "9:00 AM", "duration_min": 35 } ],
  "waiting":  [ { "kind": "walkin", "id": 2, "name": "Kwabena", "phone": null, "status": "waiting", "key_min": 545, "arrival_label": "9:05 AM" } ],
  "next_up": { "kind": "walkin", "id": 2, "...": "..." },
  "pending_requests": 1 }
```
`pending_requests` counts today's bookings still waiting for the barber to confirm.

#### GET /api/clerk/board?date=
Defaults to today. `{ "date": "...", "barbers": [ <view per active barber, display order> ] }`.

#### POST /api/clerk/walkins
```json
{ "name": "Kwabena", "phone": "0249999999", "barber_id": 4 }
```
`phone` and `barber_id` are optional; no `barber_id` means the walk-in chair (409 `no_walkin_chair` if none is set). 201 `{ "walkin": {entry}, "position": 2, "queue": <view> }`.

#### POST /api/clerk/barbers/:id/next
The "next" button. Finishes whoever is in this barber's chair (marks `done`), moves the first waiting person into the chair, and sends "you're next" to the person after them (walk-ins without a phone are skipped quietly: `alerted: false`). Optional body `{ "expected_in_chair": { "kind": "booking", "id": 7 } }` (or `null` for an empty chair): if the chair is not as the clerk saw it, nothing changes and the answer is 409 `stale_queue`; send it from the UI to make double taps and two clerks safe.
```json
{ "completed": [ { "kind": "booking", "id": 7, "name": "Ama Owusu" } ],
  "now_in_chair": { "kind": "walkin", "id": 2, "name": "Kwabena" },
  "alerted_next": { "kind": "booking", "id": 8, "name": "Kofi", "alerted": true },
  "queue": <view> }
```

#### POST /api/clerk/bookings/:id/status
`{ "status": "in_chair" | "done" | "no_show" }`. Allowed: confirmed to `in_chair` (today only, and only if the chair is empty: 409 `chair_occupied`), `in_chair` to `done`, confirmed to `no_show`. Otherwise 409 `invalid_state`. Returns `{ "booking": { "id", "status", "barber_id", "date" } }`.

#### POST /api/clerk/walkins/:id/status
`{ "status": "left" | "done" }`. `left` from waiting or in chair, `done` from in chair. Returns `{ "walkin": { "id", "status", "barber_id", "date" } }`.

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
Allowed keys: `shop_name`, `address`, `phone`, `booking_window_days` (1-180), `arrive_early_min` (0-60). Any other key is 400.

#### PUT /api/admin/barbers/:id/walkin-chair
`{ "enabled": true }` makes this barber the walk-in chair and removes the flag from whoever had it (only one chair can be the walk-in chair). 409 `has_open_bookings` if they have upcoming `requested`/`confirmed` bookings. `{ "enabled": false }` turns the flag off.

---

### GET /api/events (live updates, Server-Sent Events)
Any signed-in staff member. Use `new EventSource('/api/events')` (same-origin cookies are sent automatically). The server sends a `: ping` comment every 25 seconds and the browser reconnects by itself (`retry: 3000`). Events carry ids only, never customer details; refetch the board or bookings when one arrives.

| event | data | when |
|---|---|---|
| `booking_requested` | `{ "booking_id", "barber_id", "date", "start_min" }` | a customer booked |
| `booking_updated` | `{ "booking_id", "barber_id", "status" }` | confirmed, declined, cancelled, in chair, done, no show |
| `queue_changed` | `{ "barber_id", "date"? }` | anything that changes a queue, a profile or the walk-in chair |

A barber only receives events about their own bookings and chair; clerks and admins receive all events.
