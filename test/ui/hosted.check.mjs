// Browser check of the hosted site from start to finish: the owner adds a shop, the shop sets itself up, a customer books.
// Not part of `npm test`. Needs Playwright: PG_BIN=/usr/bin node test/ui/hosted.check.mjs   (SHOT_DIR=dir saves screenshots)
import { createRequire } from 'node:module';
import { loadConfig } from '../../src/config.js';
import { createPool } from '../../src/db.js';
import { createPlatform } from '../../src/platform/app.js';
import { migrateAll } from '../../src/platform/shops.js';
import { startPostgres } from '../helpers.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const db = await startPostgres();
const env = { NODE_ENV: 'test', JWT_SECRET: 's'.repeat(40), BCRYPT_ROUNDS: '4', DATABASE_URL: db.url, OWNER_PASSWORD: 'owner-password-1' };
const pool = createPool(loadConfig(env));
await migrateAll(pool);
const probe = (await import('node:net')).createServer();
const port = await new Promise((r) => probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => r(p)); }));
const base = `http://127.0.0.1:${port}`;
const app = createPlatform(pool, loadConfig({ ...env, PUBLIC_URL: base }));
const server = await new Promise((r) => { const s = app.listen(port, '127.0.0.1', () => r(s)); });

const browser = await chromium.launch();
const errors = [];
let failed = 0, passed = 0;
const check = async (name, fn) => { try { await fn(); passed++; console.log(`PASS ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e.message).split('\n').slice(0, 4).join('\n     ')}`); } };
const expect = (c, m) => { if (!c) throw new Error(m); };
async function newPage(viewport) {
  const page = await (await browser.newContext({ viewport })).newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => { if (r.url().startsWith(base) && r.status() >= 400 && !(r.status() === 401 && /auth\/me|owner\/api\/shops$|\/me\//.test(r.url()))) errors.push(`${r.status()} ${r.url()}`); });
  return page;
}
const shot = (page, name) => process.env.SHOT_DIR && page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png`, fullPage: true });
const toast = (page, text) => page.locator('#toasts .toast', { hasText: text }).first().waitFor();
const tab = (page, name) => page.getByRole('tab', { name }).click();

const owner = await newPage({ width: 1100, height: 900 });
const admin = await newPage({ width: 1280, height: 900 });
const cust = await newPage({ width: 390, height: 844 });
let login;

await check('owner signs in and adds a shop; the link name fills itself in', async () => {
  await owner.goto(`${base}/owner`);
  await owner.fill('#owner-password', 'owner-password-1');
  await owner.getByRole('button', { name: 'Sign in' }).click();
  await owner.fill('#shop-name', 'Kojo Cuts');
  expect(await owner.inputValue('#shop-slug') === 'kojo-cuts', 'link name');
  await owner.fill('#shop-admin_name', 'Kojo Mensah');
  await owner.getByRole('button', { name: 'Add shop' }).click();
  const text = await owner.locator('.handover pre').textContent();
  login = { url: /Set up your shop: (\S+)/.exec(text)[1], login: /Login: (\S+)/.exec(text)[1], password: /Password: (\S+)/.exec(text)[1], site: /book here: (\S+)/.exec(text)[1] };
  await owner.locator('.staff-row', { hasText: 'Kojo Cuts' }).waitFor();
  await shot(owner, 'owner');
});
await check('a new shop is empty, with no sales text and no made-up barbers', async () => {
  await cust.goto(login.site);
  await cust.locator('h1', { hasText: 'Kojo Cuts' }).waitFor();
  const text = await cust.locator('body').innerText();
  expect(/No barbers are taking bookings/i.test(text), text.slice(0, 200));
  expect(!/how it works|skip the queue|keep the cut|no waiting/i.test(text), 'sales text is back');
});
await check('the shop signs in with the handed-over login and sees what to set up', async () => {
  await admin.goto(login.url);
  await admin.fill('#login', login.login);
  await admin.fill('#password', login.password);
  await admin.click('button[type=submit]');
  await admin.waitForURL(`${base}/kojo-cuts/staff/clerk`);
  await tab(admin, 'Admin');
  await admin.getByText('Finish these and customers can book').waitFor();
  await shot(admin, 'admin-empty');
});
await check('shop details, a service with a price, a barber and a walk-in chair can all be set on the screen', async () => {
  await admin.fill('#set-address', 'Osu, Oxford Street');
  await admin.fill('#set-phone', '024 000 0001');
  await admin.getByRole('button', { name: 'Save shop details' }).click();
  await toast(admin, 'Shop details saved');
  await admin.fill('#svc-new-name', 'Haircut');
  await admin.fill('#svc-new-price', 'fifty');
  await admin.getByRole('button', { name: 'Add service' }).click();
  await admin.locator('#svc-new-price-err', { hasText: 'Enter the price' }).waitFor();
  await admin.fill('#svc-new-price', '50.50');
  await admin.getByRole('button', { name: 'Add service' }).click();
  await admin.locator('.staff-row', { hasText: 'GH₵50.50' }).waitFor();
  for (const [name, id] of [['Yaw Boateng', 'yaw'], ['Walk In', 'walkin']]) {
    await admin.fill('#new-name', name);
    await admin.fill('#new-login', id);
    await admin.getByRole('button', { name: 'Add account' }).click();
    await admin.locator('.staff-row', { hasText: name }).waitFor();
  }
  await admin.locator('.staff-row', { hasText: 'Walk In' }).getByLabel('Walk-ins only').check();
  await toast(admin, 'walk-ins only');
  await shot(admin, 'admin');
});
await check('working hours can be set for the new barber, which finishes the setup list', async () => {
  await tab(admin, 'Barbers');
  await admin.locator('.barber-card', { hasText: 'Yaw Boateng' }).locator('summary').click();
  const card = admin.locator('.barber-card', { hasText: 'Yaw Boateng' });
  for (let i = 0; i < 7; i++) await card.locator('.hours-grid .hours-row').nth(i).getByRole('button', { name: /add|open/i }).first().click();
  await card.getByRole('button', { name: /save.*hours/i }).click();
  await toast(admin, /saved/i);
  await tab(admin, 'Admin');
  await admin.locator('#set-shop_name').waitFor();
  expect(await admin.getByText('Finish these').count() === 0, 'setup list still showing');
});
await check('a customer books on a phone and lands on a working booking page', async () => {
  await cust.goto(login.site);
  await cust.getByRole('link', { name: 'Book a cut' }).first().waitFor();
  await shot(cust, 'home');
  await cust.getByRole('link', { name: 'Book a cut' }).first().click();
  await cust.waitForURL(`${base}/kojo-cuts/book`);
  await cust.locator('.day:not([disabled])').nth(1).click();
  await cust.locator('.slot:not([disabled])').first().click();
  await cust.fill('#name', 'Ama Owusu');
  await cust.fill('#phone', '0241234567');
  expect(/Your booking page shows the answer/.test(await cust.locator('.summary').innerText()), 'must not promise texts while they are off');
  await shot(cust, 'book');
  await cust.getByRole('button', { name: 'Request booking' }).click();
  await cust.getByRole('link', { name: 'Track this booking' }).click();
  await cust.waitForURL(/\/kojo-cuts\/b\/[\w-]{16}$/);
  await cust.reload();
  await cust.getByText('Waiting for the shop to confirm').waitFor();
  expect(await cust.evaluate(() => Object.keys(localStorage).every((k) => k.endsWith('/kojo-cuts'))), 'saved keys carry the shop');
});
await check('the desk hears about it live and confirms; My bookings shows it', async () => {
  await tab(admin, /Incoming/);
  await admin.locator('.req-card', { hasText: 'Ama Owusu' }).getByRole('button', { name: /confirm/i }).click();
  await admin.locator('.req-card', { hasText: 'Ama Owusu' }).waitFor({ state: 'detached' });
  await cust.goto(`${login.site}bookings`);
  await cust.locator('.booking-row', { hasText: 'Confirmed' }).waitFor();
});
await check('the desk can start any waiting person when the chair is empty', async () => {
  await tab(admin, 'Queue');
  await admin.getByRole('button', { name: 'Add walk-in' }).click();
  for (const n of ['First Man', 'Second Man']) { await admin.fill('#wi-name', n); await admin.getByRole('button', { name: 'Add to queue' }).click(); await admin.locator('.wait-row', { hasText: n }).waitFor(); }
  await shot(admin, 'queue');
  await admin.locator('.wait-row', { hasText: 'Second Man' }).getByRole('button', { name: 'Start now' }).click();
  await admin.locator('.chair-name', { hasText: 'Second Man' }).waitFor();
});
await check('a barber adds a phone photo; it is made smaller and shows on the public page', async () => {
  const b = await newPage({ width: 390, height: 844 });
  const pw = (await admin.evaluate(async () => { const r = await fetch('/kojo-cuts/api/admin/staff').then((x) => x.json()); const y = r.staff.find((s) => s.login === 'yaw'); await fetch(`/kojo-cuts/api/admin/staff/${y.id}`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-requested-with': 'barber-app' }, body: JSON.stringify({ password: 'yaw-password-1' }) }); return 'yaw-password-1'; }));
  await b.goto(login.url);
  await b.fill('#login', 'yaw'); await b.fill('#password', pw); await b.click('button[type=submit]');
  await tab(b, 'Photos');
  const big = await b.evaluate(() => { const c = document.createElement('canvas'); c.width = 3000; c.height = 2000; const x = c.getContext('2d'); x.fillStyle = '#a63'; x.fillRect(0, 0, 3000, 2000); return c.toDataURL('image/png').split(',')[1]; });
  await b.setInputFiles('#photo-file', { name: 'cut.png', mimeType: 'image/png', buffer: Buffer.from(big, 'base64') });
  await b.getByRole('button', { name: 'Add to my photos' }).click();
  await toast(b, 'Photo added');
  await cust.goto(login.site);
  await cust.getByRole('link', { name: 'Profile' }).first().click();
  const img = cust.locator('.work img').first();
  await img.scrollIntoViewIfNeeded();
  await cust.waitForFunction(() => document.querySelector('.work img')?.naturalWidth > 0);
  expect(await img.evaluate((e) => e.naturalWidth) === 1280, 'not resized');
});
await check('owner switches the shop off: customers see a clear message', async () => {
  await owner.reload();
  const row = owner.locator('.staff-row', { hasText: 'Kojo Cuts' });
  await row.getByRole('button', { name: 'Switch off' }).click();
  await row.getByRole('button', { name: /Tap again/ }).click();
  await row.getByRole('button', { name: 'Switch on' }).waitFor();
  const fresh = await (await browser.newContext()).newPage();
  expect((await fresh.goto(login.site)).status() === 503, 'status');
  await fresh.getByText('not taking bookings online right now').waitFor();
});
await check('no script errors or failed requests', async () => expect(errors.length === 0, errors.join(' | ')));

await browser.close();
app.locals.shops.close();
server.closeAllConnections();
await new Promise((r) => server.close(r));
await pool.end();
await db.stop();
console.log(`\n${passed}/${passed + failed} checks passed`);
process.exit(failed ? 1 : 0);
