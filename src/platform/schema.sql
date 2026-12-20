-- Registry of shops. Each shop's own tables (src/schema.sql) live in a separate schema named shop_<id>. Idempotent.
CREATE TABLE IF NOT EXISTS shops (
  id         SERIAL PRIMARY KEY,
  slug       TEXT NOT NULL UNIQUE CHECK (slug = lower(slug)),
  name       TEXT NOT NULL,
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
