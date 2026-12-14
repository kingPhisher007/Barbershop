// Browser check of the installable app. Not part of `npm test` (no *.test.js name).
// Needs Playwright with Chromium and the same Postgres binaries as the tests:
//   PG_BIN=/usr/bin node test/ui/pwa.check.mjs
import { createRequire } from 'node:module';
import { startTestEnv } from '../helpers.js';

const { chromium } = createRequire(import.meta.url)('playwright');

const env = await startTestEnv({ now: new Date().toISOString() });
const browser = await chromium.launch();
const results = [];
const errors = [];
const check = async (name, fn) => {
  try { await fn(); results.push([true, name]); console.log(`PASS ${name}`); } catch (e) { results.push([false, name]); console.log(`FAIL ${name}\n     ${String(e.message).split('\n')[0]}`); }
};
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

// A day the shop is open (Mon-Sat), at least tomorrow.
const today = new Date().toISOString().slice(0, 10);
let offset = 1;
const dayStr = (n) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
while (new Date(`${dayStr(offset)}T00:00:00Z`).getUTCDay() === 0) offset++;
const DAY = dayStr(offset);

const PHONES = { 'small 360x740': { width: 360, height: 740 }, 'iPhone 390x844': { width: 390, height: 844 }, 'large 430x932': { width: 430, height: 932 } };
async function newPage(viewport) {
  const ctx = await browser.newContext({ viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|ERR_|Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
  return page;
}
async function login(page, who) {
  await page.goto(`${env.baseUrl}/staff/login`, { waitUntil: 'domcontentloaded' });
  await page.fill('#login', who);
  await page.fill('#password', env.seedPassword);
  await page.click('button[type=submit]');
  await page.waitForURL(/\/staff\/(clerk|barber|admin)/);
}


const SHOT = process.env.SHOT_DIR;
const phone = { width: 390, height: 844 };
const ctx = await browser.newContext({ viewport: phone, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|ERR_|Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });

await check('the service worker installs and takes control of the site', async () => {
  await page.goto(`${env.baseUrl}/`, { waitUntil: 'load' });
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload({ waitUntil: 'load' });
  expect(await page.evaluate(() => !!navigator.serviceWorker.controller), 'page is not controlled');
  const names = await page.evaluate(async () => (await caches.keys()).sort().join());
  expect(/static-v1/.test(names), names);
});

await check('Chrome sees both apps as installable', async () => {
  const cdp = await ctx.newCDPSession(page);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  expect(installabilityErrors.length === 0, JSON.stringify(installabilityErrors));
});

await check('first load is small: compressed transfer of the customer site', async () => {
  const fresh = await browser.newContext({ viewport: phone, serviceWorkers: 'block' });
  const p = await fresh.newPage();
  await p.goto(`${env.baseUrl}/`, { waitUntil: 'load' });
  await p.waitForSelector('footer');
  const r = await p.evaluate(() => performance.getEntriesByType('resource').filter((e) => e.name.startsWith(location.origin)).map((e) => [e.name.replace(location.origin, ''), e.encodedBodySize, e.decodedBodySize]));
  const enc = r.reduce((n, x) => n + x[1], 0), dec = r.reduce((n, x) => n + x[2], 0);
  console.log(`     ${r.length} files, ${(enc / 1024).toFixed(1)} KB over the wire (${(dec / 1024).toFixed(1)} KB unzipped)`);
  expect(enc < dec * 0.6, 'not compressed');
  await fresh.close();
});

await check('offline: the shop opens from the saved copy and says it cannot reach the server', async () => {
  await ctx.setOffline(true);
  const res = await page.goto(`${env.baseUrl}/book`, { waitUntil: 'domcontentloaded' });
  expect(res && res.status() === 200, 'no response from the service worker');
  await page.locator('.fatal', { hasText: 'Shop unavailable' }).waitFor({ timeout: 6000 });
  expect(await page.locator('.pole').count() === 1, 'shell did not draw');
  if (SHOT) await page.screenshot({ path: `${SHOT}/offline-customer.png` });
});

await check('offline: the staff app also opens, and the API is never served from the cache', async () => {
  const res = await page.goto(`${env.baseUrl}/staff/login`, { waitUntil: 'domcontentloaded' });
  expect(res && res.status() === 200, 'no response');
  await page.waitForTimeout(800);
  const cached = await page.evaluate(async () => { const c = await caches.open('static-v1'); return (await c.keys()).map((r) => new URL(r.url).pathname).filter((u) => u.startsWith('/api/')); });
  expect(cached.length === 0, `API responses stored: ${cached}`);
  await ctx.setOffline(false);
});

await check('back online, a booking page still loads real data', async () => {
  await page.goto(`${env.baseUrl}/`, { waitUntil: 'load' });
  await page.locator('.card-actions, .barber-card, [data-barber], a[href^="/barber/"]').first().waitFor({ timeout: 8000 });
  if (SHOT) await page.screenshot({ path: `${SHOT}/home.png` });
});

await check('a barber photo is kept on the phone after the first view', async () => {
  const { writeFileSync } = await import('node:fs');
  const { default: path } = await import('node:path');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
  writeFileSync(path.join(env.config.uploadDir, 'phototest.png'), png);
  await page.evaluate(() => fetch('/uploads/phototest.png').then((r) => r.blob()));
  await page.waitForTimeout(300);
  const kept = await page.evaluate(async () => !!(await (await caches.open('images-v1')).match('/uploads/phototest.png')));
  expect(kept, 'photo not stored');
});

await check('no script errors', async () => expect(errors.length === 0, errors.join(' | ')));
await browser.close();
await env.stop();
const failed = results.filter(([ok]) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
