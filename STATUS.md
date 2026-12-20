# Status (2026-12-20)

One hosted site for many barber shops. The site owner adds each shop at `/owner`; the shop's admin sets it up at `/<shop>/staff/`; customers book at `/<shop>/`.

## Working and tested
- Owner screen: add a shop, hand over its first login, switch a shop on or off, reset a locked-out admin, download a backup, send a test text.
- Shop admin screen: shop details, services and prices, staff accounts, walk-in chair, permissions, who confirms bookings, backup and restore. A short list shows what is missing before customers can book.
- Clerk desk, barber screen, customer booking pages, installable on phones.
- Shops are kept apart: own tables, own session key, own links.
- Bookings go ahead of walk-ins who would make them late; the clerk can start anyone when the chair is empty.

## Not proven yet
- Hubtel and WhatsApp have never sent a real message. Use "Send a test text" at `/owner` once the keys are in.

## Not built
- Blocking customers who keep missing bookings.
- Taking payment, from customers or from shops.
- Changing a shop's link name after it is created.
