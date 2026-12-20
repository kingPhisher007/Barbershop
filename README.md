# Barber shop booking

Hosted online booking and live queue for barber shops. Each shop has its own address on one site:

| Address | Who it is for |
|---|---|
| `/<shop>/` | Customers: see barbers and prices, book, follow or cancel a booking |
| `/<shop>/staff/` | The shop: clerk desk, barber schedule, admin settings |
| `/owner` | You: add shops, switch them on or off |

Node 22, Express 5, Postgres. Plain HTML, CSS and JavaScript pages, no build step.

## Run it on your computer

```
cp .env.example .env        # set DATABASE_URL, JWT_SECRET and OWNER_PASSWORD
npm install
npm start                   # http://localhost:3000/owner
npm run demo                # optional: a made-up shop at /demo/ (refuses to run in production)
```

Tables are created and updated at every start. `docker compose up --build` runs the app with its own Postgres.

## Going live

1. A Postgres database. With Supabase use the **Session pooler** connection string (port 5432). The transaction pooler (6543) must not be used: each connection is pointed at one shop's tables and has to stay that way.
2. Give the app its own database role that may create schemas, and nothing more.
3. Set `DATABASE_URL`, `DATABASE_SSL=true`, `JWT_SECRET`, `OWNER_PASSWORD`, `NODE_ENV=production`. Outside Render also set `PUBLIC_URL`. The server refuses to start in production if these are missing or weak.
4. Open `/owner`, add a shop, send it the message shown.

Changing `JWT_SECRET` signs every staff member out. Nothing else is lost.

## Text messages

Off by default, and the pages then do not promise any. For Hubtel SMS set `ALERT_PROVIDER=hubtel`, `HUBTEL_CLIENT_ID`, `HUBTEL_CLIENT_SECRET` and `HUBTEL_SENDER_ID` (the sender name Hubtel approved, at most 11 characters), restart, then use "Send a test text" at `/owner`. WhatsApp Cloud API works the same way with the `WHATSAPP_*` settings. Every attempt is kept in the shop's `alerts_log` table with the provider's answer.

## How shops are kept apart

Each shop's tables are in their own Postgres schema, `shop_<id>`. `scopedPool` in `src/db.js` points a connection at that schema before any query runs, so the shop code (`src/app.js` and below) has no way to name another shop. Each shop signs sessions with its own key. Nothing is created in `public`, which Supabase exposes over its API. `test/platform.test.js` checks all of this.

## Layout

```
src/server.js      start: update tables, listen
src/platform/      many shops: registry, /owner API, routing /<shop> to its app
src/app.js         one shop: pages, API, live events
src/schema.sql     one shop's tables
src/pages/         HTML pages, filled in with the shop's name
src/routes/ src/services/ src/middleware/
public/            scripts, styles, icons, service worker
scripts/           demo data, icon drawing
API.md             every route
```

## Tests

```
PG_BIN=/usr/bin npm test
```

Starts a throwaway Postgres. `PG_BIN` is the folder with `initdb`. `TEST_DATABASE_URL` uses your own database instead, **which is wiped**. Browser checks need Playwright: `node test/ui/hosted.check.mjs` (owner to customer, start to finish), and `clerk-control`, `backup`, `mobile`, `pwa`.

When you add a script file, add it to the `modulepreload` lines in `src/pages/`; a test fails until they match. When you change the rules in `public/sw.js`, raise `VERSION` in it. When you add a table, add it to `TABLES` in `src/services/backup.js`.
