// Shops on this site: creating one, switching it on or off, and what the owner sees about each.
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import bcrypt from 'bcryptjs';
import { scopedPool, withTx } from '../db.js';
import { migrate, migrateSql } from '../migrate.js';
import { HttpError, badRequest, conflict, notFound } from '../middleware/errors.js';
import { recordAudit } from '../services/audit.js';

const PLATFORM_SQL = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
const SHOP_SQL = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
export const PLATFORM_SCHEMA = 'platform';
export const schemaOf = (shopId) => `shop_${Number(shopId)}`;

// Addresses the site itself uses, so no shop may take them.
const RESERVED = new Set(['api', 'owner', 'admin', 'staff', 'css', 'js', 'icons', 'uploads', 'book', 'bookings', 'barber', 'barbers', 'login', 'help', 'about', 'www', 'public', 'static', 'assets']);
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/;
export function parseSlug(v) {
  const slug = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (!SLUG_RE.test(slug) || slug.includes('--')) throw badRequest('The link name needs 3 to 40 letters, digits or single dashes, for example kojo-cuts', 'slug');
  if (RESERVED.has(slug)) throw badRequest('That link name is used by the site itself. Pick another.', 'slug');
  return slug;
}

/** Each shop signs its staff sessions with its own key, so a session from one shop means nothing in another. */
export const shopSecret = (config, shopId) => createHmac('sha256', config.jwtSecret).update(`shop:${shopId}`).digest('hex');

export const newPassword = () => randomBytes(9).toString('base64url');

/** Create or update the registry and every shop's tables. Runs at each start. */
export async function migrateAll(pool) {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS ${PLATFORM_SCHEMA}`);
  const platform = scopedPool(pool, PLATFORM_SCHEMA);
  await migrateSql(platform, PLATFORM_SQL);
  const { rows } = await platform.query('SELECT id FROM shops ORDER BY id');
  for (const s of rows) await migrate(scopedPool(pool, schemaOf(s.id)));
  return rows.length;
}

/** Make a shop with its own empty tables, its details and its first admin account, all or nothing. */
export async function createShop(pool, config, { name, slug, phone = null, address = '', adminName, adminLogin }) {
  const password = newPassword();
  const hash = await bcrypt.hash(password, config.bcryptRounds);
  const shop = await withTx(scopedPool(pool, PLATFORM_SCHEMA), async (db) => {
    const ins = await db.query('INSERT INTO shops (slug, name) VALUES ($1,$2) ON CONFLICT (slug) DO NOTHING RETURNING *', [slug, name]);
    if (!ins.rowCount) throw conflict('slug_taken', 'Another shop already uses that link name');
    const schema = schemaOf(ins.rows[0].id);
    await db.query(`CREATE SCHEMA ${schema}`);
    await db.query(`SET LOCAL search_path TO ${schema}`); // ends with this transaction
    await db.query(SHOP_SQL);
    for (const [k, v] of Object.entries({ shop_name: name, phone, address, booking_window_days: 30, arrive_early_min: 5, booking_mode: 'clerk' })) {
      await db.query('INSERT INTO settings (key, value) VALUES ($1,$2)', [k, JSON.stringify(v)]);
    }
    await db.query("INSERT INTO staff (role, name, login, password_hash) VALUES ('admin',$1,$2,$3)", [adminName, adminLogin, hash]);
    await recordAudit(db, { id: null, name: 'Site owner' }, { action: 'shop_created', summary: `The shop was set up with ${adminName} as admin` });
    return ins.rows[0];
  });
  return { shop, admin: { login: adminLogin, password } };
}

export async function findShop(pool, slug) {
  return (await scopedPool(pool, PLATFORM_SCHEMA).query('SELECT * FROM shops WHERE slug=$1', [slug])).rows[0] ?? null;
}

export async function shopById(pool, id) {
  const s = (await scopedPool(pool, PLATFORM_SCHEMA).query('SELECT * FROM shops WHERE id=$1', [id])).rows[0];
  if (!s) throw notFound('Shop not found');
  return s;
}

/** Every shop with a few numbers, newest first. */
export async function listShops(pool) {
  const { rows } = await scopedPool(pool, PLATFORM_SCHEMA).query('SELECT * FROM shops ORDER BY id DESC');
  const out = [];
  for (const s of rows) {
    const q = await scopedPool(pool, schemaOf(s.id)).query(`
      SELECT COALESCE((SELECT value #>> '{}' FROM settings WHERE key='shop_name'), '') AS name,
             (SELECT value #>> '{}' FROM settings WHERE key='phone') AS phone,
             (SELECT count(*) FROM barbers WHERE active) AS barbers,
             (SELECT count(*) FROM bookings WHERE created_at > now() - interval '30 days') AS bookings_30d,
             (SELECT count(*) FROM alerts_log WHERE status='failed' AND created_at > now() - interval '7 days') AS failed_messages_7d,
             (SELECT json_agg(login ORDER BY id) FROM staff WHERE role='admin' AND active) AS admins`);
    out.push({ id: s.id, slug: s.slug, active: s.active, created_at: s.created_at, ...q.rows[0], name: q.rows[0].name || s.name, admins: q.rows[0].admins ?? [] });
  }
  return out;
}

export async function setShopActive(pool, id, active) {
  await shopById(pool, id);
  return (await scopedPool(pool, PLATFORM_SCHEMA).query('UPDATE shops SET active=$2 WHERE id=$1 RETURNING *', [id, active])).rows[0];
}

/** For an admin who is locked out: a new password, and every open session of that account ends. */
export async function resetAdmin(pool, config, id, login) {
  await shopById(pool, id);
  const password = newPassword();
  const hash = await bcrypt.hash(password, config.bcryptRounds);
  await withTx(scopedPool(pool, schemaOf(id)), async (db) => {
    const up = await db.query("UPDATE staff SET password_hash=$2, token_version=token_version+1 WHERE login=$1 AND role='admin' AND active RETURNING name", [login, hash]);
    if (!up.rowCount) throw new HttpError(404, 'not_found', 'No active admin has that login');
    await recordAudit(db, { id: null, name: 'Site owner' }, { action: 'staff_password_reset', summary: `The site owner reset ${up.rows[0].name}'s password` });
  });
  return { login, password };
}
