# Clerk control: design (short)

Date: 2026-12-12. Status: approved by dr_doak ("lets build").

## Intent and why
The app feels rigid. Today a booking request goes straight to the barber, who confirms or declines it and also edits his own hours, time off, cut time and buffer. The clerk only runs the queue. dr_doak wants the clerk to handle everything: a booking comes in, she works it out, then forwards it to the barber. The barber should only see his schedule and keep his profile and best work. The app stays specialized, but gains control over what happens on accounts.

## Goals
1. New requests land with the clerk ("Incoming"). Her confirm is the forward: only then does the barber get his alert and the customer get the confirmation message.
2. Clerk can: confirm, change time, move to another barber, decline with a reason, cancel later, and book on a customer's behalf (phone calls).
3. Barber account is read-mostly: schedule (today + upcoming), profile, portfolio. No confirm/decline, no hours/time off/cut time/buffer editing.
4. Clerk (and admin) manage each barber's hours, time off, cut time and buffer.
5. Control layer: admin can switch a barber's account on/off and set what a barber may edit; every change writes a history line (who, what, when) that clerk/admin can read.
6. Owner setting `booking_mode`: `clerk` (requests wait for the clerk, default) or `auto` (requests confirm immediately, for days she is away).

## Non-goals
- Blocking customers who no-show (not asked for; leave for later).
- Customer accounts, payments, deposits.
- Full admin UI for staff/services/prices (still API-only), except the small admin controls above.

## Anti-goals
- A barber being able to change what customers can book.
- A change landing without a history line.
- Breaking the customer booking flow or the clerk's queue board.

## Constraints
- Build on current stack: Node + Express + Postgres, plain HTML/CSS/JS in public/. Schema stays idempotent (`CREATE ... IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`). Existing 131 tests keep passing; new behaviour gets tests.
- The app is live on Render (free, shared Postgres, own `barber` schema), so migrations must be additive and safe on existing rows.
- Slot engine must keep honouring hours/time off/cut time, now edited by clerk.

## Approaches considered
A. Keep the barber's endpoints but gate them with permission flags; add clerk endpoints beside them. (Chosen.) Smallest change, existing tests mostly hold, flags give the "control".
B. Remove barber write endpoints and rebuild the barber role as read-only. Cleaner, but throws away working code and tests, and leaves no room for the owner to hand a barber more rights.
C. Add a separate "manager" role between clerk and admin. More roles than a one-shop app needs.

## Decisions (dr_doak's)
Clerk is the control point; barber sees schedule + profile + portfolio only; history log included; owner switch for auto-confirm.

## My calls (builder's, flag if wrong)
- Default `booking_mode` = `clerk`. Existing `requested` bookings stay requested and show in Incoming.
- Barber permission flags default to: may edit profile and portfolio = on; hours, time off, cut time/buffer = off.
- Clerk changing a confirmed booking's time/barber re-sends the customer and barber alerts.
- History is read-only, newest first, last 200 entries on screen.
- Clerk and admin both get the same desk; admin additionally gets account on/off, flags and `booking_mode`.

## Left to the builder
Exact endpoint names, table shape for the history log, screen layout (follow the existing staff look in public/css/staff.css).
