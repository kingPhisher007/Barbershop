// Safe to re-run: only inserts what is missing, never overwrites edits, never resets passwords.
// Passwords: SEED_PASSWORD env, or random per account; printed once for newly created accounts only.
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { loadConfig } from './config.js';
import { createPool, withTx } from './db.js';
import { migrate } from './migrate.js';

const SETTINGS = {
  shop_name: 'The Barber Shop',
  address: 'Accra, Ghana',
  phone: '+233200000000',
  currency: 'GHS',
  timezone: 'Africa/Accra',
  booking_window_days: 30,
  arrive_early_min: 5,
};

const SERVICES = [
  { name: 'Haircut', kind: 'avg', minutes: 0, price: 4000 },
  { name: 'Haircut + beard', kind: 'avg_plus', minutes: 15, price: 6000 },
  { name: 'Beard trim', kind: 'fixed', minutes: 20, price: 2500 },
  { name: 'Kids cut', kind: 'fixed', minutes: 30, price: 3000 },
];

const BARBERS = [
  { login: 'kojo', name: 'Kojo Mensah', specialty: 'Fades & tapers', avg: 35, phone: '+233200000001', sort: 1, walkin: false },
  { login: 'yaw', name: 'Yaw Boateng', specialty: 'Beards & line-ups', avg: 30, phone: '+233200000002', sort: 2, walkin: false },
  { login: 'kwame', name: 'Kwame Asare', specialty: 'Classic cuts & kids', avg: 40, phone: '+233200000003', sort: 3, walkin: false },
  { login: 'sam', name: 'Sam', specialty: 'Walk-in chair', avg: 30, phone: '+233200000004', sort: 4, walkin: true },
];

const OTHER_STAFF = [
  { login: 'clerk', role: 'clerk', name: 'Front Desk', phone: '+233200000010' },
  { login: 'admin', role: 'admin', name: 'Shop Admin', phone: '+233200000011' },
];

/** @returns {Promise<Array<{login:string, role:string, password:string}>>} credentials of NEWLY created accounts */
export async function seed(pool, { password = process.env.SEED_PASSWORD, rounds = 10, log = () => {} } = {}) {
  const created = [];
  await withTx(pool, async (db) => {
    for (const [key, value] of Object.entries(SETTINGS)) {
      await db.query('INSERT INTO settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO NOTHING', [key, JSON.stringify(value)]);
    }
    for (const s of SERVICES) {
      const ex = await db.query('SELECT 1 FROM services WHERE name=$1', [s.name]);
      if (!ex.rowCount) {
        await db.query('INSERT INTO services (name, kind, minutes, price_pesewas) VALUES ($1,$2,$3,$4)', [s.name, s.kind, s.minutes, s.price]);
      }
    }
    const ensureStaff = async (login, role, name, phone) => {
      const ex = await db.query('SELECT id FROM staff WHERE login=$1', [login]);
      if (ex.rowCount) return ex.rows[0].id;
      const pw = password || randomBytes(9).toString('base64url');
      const hash = await bcrypt.hash(pw, rounds);
      const r = await db.query(
        'INSERT INTO staff (role, name, login, phone, password_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [role, name, login, phone, hash],
      );
      created.push({ login, role, password: pw });
      return r.rows[0].id;
    };
    for (const b of BARBERS) {
      const staffId = await ensureStaff(b.login, 'barber', b.name, b.phone);
      let bar = await db.query('SELECT id FROM barbers WHERE staff_id=$1', [staffId]);
      if (!bar.rowCount) {
        bar = await db.query(
          `INSERT INTO barbers (staff_id, display_name, specialty, avg_cut_min, public_phone, is_walkin_chair, sort)
           VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [staffId, b.name, b.specialty, b.avg, b.phone, b.walkin, b.sort],
        );
        for (let wd = 1; wd <= 6; wd++) {
          await db.query('INSERT INTO working_hours (barber_id, weekday, start_min, end_min) VALUES ($1,$2,540,1080)', [bar.rows[0].id, wd]);
        }
      }
    }
    for (const s of OTHER_STAFF) await ensureStaff(s.login, s.role, s.name, s.phone);
  });
  for (const c of created) log(`created ${c.role} "${c.login}"` + (password ? " (password from SEED_PASSWORD)" : ` password: ${c.password}`));
  if (!created.length) log('nothing to create; seed data already present');
  return created;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = loadConfig();
  const pool = createPool(config);
  migrate(pool)
    .then(() => seed(pool, { rounds: config.bcryptRounds, log: console.log }))
    .then((c) => {
      if (c.length && !process.env.SEED_PASSWORD) console.log('Store these passwords now; they are not shown again.');
    })
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
