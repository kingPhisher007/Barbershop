-- Barber app schema. Idempotent: safe to run on every start.
-- Dates are DATE, times are minutes since local midnight (Africa/Accra, UTC+0).

CREATE TABLE IF NOT EXISTS staff (
  id            SERIAL PRIMARY KEY,
  role          TEXT NOT NULL CHECK (role IN ('barber','clerk','admin')),
  name          TEXT NOT NULL,
  login         TEXT NOT NULL UNIQUE CHECK (login = lower(login)),
  phone         TEXT,
  password_hash TEXT NOT NULL,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS barbers (
  id              SERIAL PRIMARY KEY,
  staff_id        INTEGER NOT NULL UNIQUE REFERENCES staff(id) ON DELETE CASCADE,
  display_name    TEXT NOT NULL,
  specialty       TEXT NOT NULL DEFAULT '',
  bio             TEXT NOT NULL DEFAULT '',
  avg_cut_min     INTEGER NOT NULL DEFAULT 30 CHECK (avg_cut_min BETWEEN 10 AND 120),
  buffer_min      INTEGER NOT NULL DEFAULT 5 CHECK (buffer_min BETWEEN 0 AND 60),
  public_phone    TEXT,
  is_walkin_chair BOOLEAN NOT NULL DEFAULT FALSE,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  sort            INTEGER NOT NULL DEFAULT 0
);
-- At most one walk-in chair.
CREATE UNIQUE INDEX IF NOT EXISTS barbers_one_walkin_chair ON barbers (is_walkin_chair) WHERE is_walkin_chair;

CREATE TABLE IF NOT EXISTS working_hours (
  id        SERIAL PRIMARY KEY,
  barber_id INTEGER NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
  weekday   INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6), -- 0 = Sunday
  start_min INTEGER NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
  end_min   INTEGER NOT NULL CHECK (end_min BETWEEN 1 AND 1440),
  CHECK (end_min > start_min)
);
CREATE INDEX IF NOT EXISTS working_hours_barber ON working_hours (barber_id, weekday);

CREATE TABLE IF NOT EXISTS time_off (
  id        SERIAL PRIMARY KEY,
  barber_id INTEGER NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
  date      DATE NOT NULL,
  reason    TEXT NOT NULL DEFAULT '',
  UNIQUE (barber_id, date)
);

CREATE TABLE IF NOT EXISTS services (
  id             SERIAL PRIMARY KEY,
  name           TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('avg','avg_plus','fixed')),
  minutes        INTEGER NOT NULL DEFAULT 0 CHECK (minutes BETWEEN 0 AND 240),
  price_pesewas  INTEGER NOT NULL CHECK (price_pesewas >= 0),
  active         BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS portfolio (
  id         SERIAL PRIMARY KEY,
  barber_id  INTEGER NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
  image_path TEXT NOT NULL,
  caption    TEXT NOT NULL DEFAULT '',
  sort       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS portfolio_barber ON portfolio (barber_id, sort);

CREATE TABLE IF NOT EXISTS customers (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  phone      TEXT NOT NULL UNIQUE,
  token      TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bookings (
  id            SERIAL PRIMARY KEY,
  customer_id   INTEGER NOT NULL REFERENCES customers(id),
  barber_id     INTEGER NOT NULL REFERENCES barbers(id),
  service_id    INTEGER NOT NULL REFERENCES services(id),
  date          DATE NOT NULL,
  start_min     INTEGER NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
  duration_min  INTEGER NOT NULL CHECK (duration_min > 0),
  price_pesewas INTEGER NOT NULL CHECK (price_pesewas >= 0),
  status        TEXT NOT NULL DEFAULT 'requested'
                CHECK (status IN ('requested','confirmed','declined','cancelled','in_chair','done','no_show')),
  manage_token  TEXT NOT NULL UNIQUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bookings_barber_date ON bookings (barber_id, date);
CREATE INDEX IF NOT EXISTS bookings_customer ON bookings (customer_id, date DESC);

CREATE TABLE IF NOT EXISTS walkins (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  phone      TEXT,
  barber_id  INTEGER REFERENCES barbers(id),
  date       DATE NOT NULL,
  status     TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','in_chair','done','left')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  called_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS walkins_barber_date ON walkins (barber_id, date);

CREATE TABLE IF NOT EXISTS alerts_log (
  id         SERIAL PRIMARY KEY,
  channel    TEXT NOT NULL,
  to_phone   TEXT,
  template   TEXT NOT NULL,
  payload    JSONB NOT NULL DEFAULT '{}'::jsonb,
  status     TEXT NOT NULL CHECK (status IN ('sent','failed','skipped')),
  error      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value JSONB NOT NULL
);

-- Bumped on password change/reset; a session token carries the value it was issued under, so older sessions die at once.
ALTER TABLE staff ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;

-- History of every change (who did what), shown to clerk and admin.
CREATE TABLE IF NOT EXISTS audit_log (
  id             SERIAL PRIMARY KEY,
  at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  actor_name     TEXT NOT NULL,
  action         TEXT NOT NULL,
  barber_id      INTEGER,
  booking_id     INTEGER,
  summary        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_log_at ON audit_log (at DESC, id DESC);

-- What a barber may change on his own account. The clerk and admin decide.
ALTER TABLE barbers ADD COLUMN IF NOT EXISTS can_edit_profile   BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE barbers ADD COLUMN IF NOT EXISTS can_edit_portfolio BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE barbers ADD COLUMN IF NOT EXISTS can_edit_hours     BOOLEAN NOT NULL DEFAULT FALSE;

-- Uploaded photos (portfolio.image_path = name). Kept here because the server's disk is wiped on every deploy.
CREATE TABLE IF NOT EXISTS photo_files (
  name       TEXT PRIMARY KEY,
  mime       TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp')),
  bytes      BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
