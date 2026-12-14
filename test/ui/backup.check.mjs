// Browser check of the backup screens. Not part of `npm test` (no *.test.js name).
// Needs Playwright with Chromium and the same Postgres binaries as the tests:
//   PG_BIN=/usr/bin node test/ui/backup.check.mjs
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

async function newPage(viewport) {
  const ctx = await browser.newContext({ viewport });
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
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const toast = (page, text) => page.locator('#toasts .toast', { hasText: text }).first().waitFor({ timeout: 6000 });

const page = await newPage({ width: 1280, height: 900 });
await login(page, 'admin');
await page.goto(`${env.baseUrl}/staff/admin`, { waitUntil: 'domcontentloaded' });

await check('Admin tab shows a dot while a backup is due, and the Backup card says none yet', async () => {
  await page.locator('.tab', { hasText: 'Admin' }).locator('.dot').waitFor({ timeout: 6000 });
  expect(await page.locator('.backup-due', { hasText: 'No backup has been downloaded yet' }).count() === 1, 'no due line');
});
let saved;
await check('download gives a .jsonl.gz file and the dot clears', async () => {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('a', { hasText: 'Download a backup' }).click()]);
  expect(/^barber-backup-.*\.jsonl\.gz$/.test(dl.suggestedFilename()), dl.suggestedFilename());
  saved = await dl.path();
  await page.locator('.tab .dot').waitFor({ state: 'detached', timeout: 6000 });
  expect(await page.locator('text=Last backup downloaded').count() === 1, 'no last-backup line');
});
await check('restore needs a file, then a second tap, then reloads signed in', async () => {
  await page.locator('button', { hasText: 'Restore from this file' }).click();
  await page.locator('button', { hasText: 'Tap again' }).click();
  await toast(page, 'Choose a backup file first');
  await page.setInputFiles('#restore-file', saved);
  await page.locator('button', { hasText: 'Restore from this file' }).click();
  await page.locator('button', { hasText: 'Tap again' }).click();
  await toast(page, 'Restored');
  await page.waitForLoadState('domcontentloaded');
  await page.locator('.tab', { hasText: 'Admin' }).waitFor({ timeout: 8000 });
});
await check('no sideways scroll on a phone', async () => {
  const p = await newPage({ width: 390, height: 800 });
  await login(p, 'admin');
  await p.goto(`${env.baseUrl}/staff/admin`, { waitUntil: 'domcontentloaded' });
  await p.locator('text=Backup and restore').waitFor();
  expect(await noSideScroll(p), 'scrolls sideways');
});
await check('no script errors', async () => expect(errors.length === 0, errors.join(' | ')));

await browser.close();
await env.stop();
const failed = results.filter(([ok]) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
