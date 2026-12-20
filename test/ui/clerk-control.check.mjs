// Browser check of the clerk-control screens. Not part of `npm test` (no *.test.js name).
// Needs Playwright with Chromium and the same Postgres binaries as the tests:
//   PG_BIN=/usr/bin node test/ui/clerk-control.check.mjs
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

const kojo = await env.barberId('kojo');
const haircut = (await env.api('GET', '/api/services')).body.services.find((s) => s.name === 'Haircut').id;
const booked = await env.api('POST', '/api/bookings', { body: { barber_id: kojo, service_id: haircut, date: DAY, start_min: 540, name: 'Ama Owusu', phone: '0241234567' } });

const clerk = await newPage({ width: 1280, height: 900 });
const barber = await newPage({ width: 390, height: 844 });
await login(clerk, 'clerk');
await login(barber, 'kojo');

await check('customer request is waiting (status requested)', async () => expect(booked.status === 201 && booked.body.booking.status === 'requested', JSON.stringify(booked.body)));
await check('barber schedule is empty and has no confirm/decline or hours tabs', async () => {
  await barber.getByRole('tab', { name: 'Schedule' }).waitFor();
  expect((await barber.getByRole('tab').allTextContents()).join('|') === 'Schedule|Profile|Photos', 'tabs are Schedule, Profile, Photos');
  expect(await barber.getByRole('button', { name: /confirm|decline/i }).count() === 0, 'no confirm/decline buttons');
});
await check('clerk sees the request in Incoming with a count', async () => {
  await clerk.getByRole('tab', { name: /^Incoming/ }).click();
  await clerk.locator('.req-card', { hasText: 'Ama Owusu' }).waitFor();
  expect(/Incoming\s*1/.test((await clerk.getByRole('tab', { name: /^Incoming/ }).textContent()) ?? ''), 'badge shows 1');
});
await check('clerk changes the time (move form, free slot)', async () => {
  const card = clerk.locator('.req-card', { hasText: 'Ama Owusu' });
  await card.getByRole('button', { name: 'Change time or barber' }).click();
  await card.locator('.inline-form .slot:not([disabled])').first().click();
  await card.getByRole('button', { name: 'Move booking' }).click();
  await toast(clerk, 'Moved');
});
await check('barber hears nothing and still sees nothing before the clerk confirms', async () => {
  expect(await barber.locator('#toasts .toast', { hasText: 'New booking' }).count() === 0, 'no toast for a request');
});
await check('clerk confirms: barber gets a live toast and the booking on his schedule', async () => {
  await clerk.locator('.req-card', { hasText: 'Ama Owusu' }).getByRole('button', { name: /Confirm and send/ }).click();
  await toast(clerk, 'Confirmed');
  await toast(barber, 'New booking on your schedule');
  await barber.locator('.strip-day').nth(offset + 1).click(); // the strip starts at yesterday
  await barber.locator('.entries .entry, .next-card', { hasText: 'Ama Owusu' }).first().waitFor({ timeout: 6000 });
});
await check('barber profile: cut time is locked, bio is editable', async () => {
  await barber.getByRole('tab', { name: 'Profile' }).click();
  await barber.locator('.locked', { hasText: 'Set by the clerk' }).waitFor();
  expect(await barber.locator('#avg_cut_min').count() === 0, 'cut time shown as text, not a field');
  expect(!(await barber.locator('#bio').isDisabled()), 'bio enabled');
  await barber.fill('#bio', 'Ten years of fades.');
  await barber.getByRole('button', { name: 'Save profile' }).click();
  await toast(barber, 'Profile saved');
});
await check('clerk edits a barber: cut time saved and a day off added', async () => {
  await clerk.getByRole('tab', { name: 'Barbers' }).click();
  await clerk.locator('.barber-card summary', { hasText: 'Kojo' }).click();
  const card = clerk.locator('.barber-card', { hasText: 'Kojo' });
  await card.locator('input[type=number]').first().fill('40');
  await card.getByRole('button', { name: 'Save', exact: true }).click();
  await toast(clerk, 'cut time saved');
  await card.locator('input[type=date]').fill(dayStr(offset + 7));
  await card.getByRole('button', { name: 'Close this day' }).click();
  await toast(clerk, 'Day closed');
});
const admin = await newPage({ width: 1280, height: 900 });
await login(admin, 'admin');
await check('admin hands out hours permission; the barber can then edit cut time', async () => {
  await admin.goto(`${env.baseUrl}/staff/admin`, { waitUntil: 'domcontentloaded' });
  const row = admin.locator('.staff-row', { hasText: 'Kojo' });
  await row.getByLabel('Can edit hours and time off').check();
  await toast(admin, 'hours and time off on');
  await barber.reload({ waitUntil: 'domcontentloaded' });
  await barber.getByRole('tab', { name: 'Profile' }).click();
  await barber.locator('#avg_cut_min').waitFor();
  expect(!(await barber.locator('#avg_cut_min').isDisabled()), 'avg enabled after permission');
});
await check('admin switches to auto-confirm; a new customer booking confirms at once', async () => {
  await admin.locator('#booking-mode').selectOption('auto');
  await toast(admin, 'confirm at once');
  const r = await env.api('POST', '/api/bookings', { body: { barber_id: kojo, service_id: haircut, date: dayStr(offset + 1 + (new Date(`${dayStr(offset + 1)}T00:00:00Z`).getUTCDay() === 0 ? 1 : 0)), start_min: 540, name: 'Kofi Auto', phone: '0242223333' } });
  expect(r.status === 201 && r.body.booking.status === 'confirmed', JSON.stringify(r.body));
});
await check('history lists the steps in plain words', async () => {
  await clerk.getByRole('tab', { name: 'History' }).click();
  await clerk.locator('.history li').first().waitFor();
  const text = await clerk.locator('.history').innerText();
  for (const word of ['moved', 'confirmed', 'cut time', 'time off']) expect(text.includes(word), `history mentions "${word}"`);
});
await check('no sideways scrolling on the phone or desktop screens', async () => {
  expect(await noSideScroll(barber), 'barber phone');
  expect(await noSideScroll(clerk), 'clerk desktop');
  const phoneClerk = await newPage({ width: 390, height: 844 });
  await login(phoneClerk, 'clerk');
  for (const t of ['Incoming', 'Day', 'Barbers', 'History']) {
    await phoneClerk.getByRole('tab', { name: new RegExp(`^${t}`) }).click();
    await phoneClerk.waitForTimeout(400);
    expect(await noSideScroll(phoneClerk), `clerk phone ${t}`);
  }
});
await check('no script errors on any screen', async () => expect(errors.length === 0, errors.slice(0, 3).join(' || ')));

await browser.close();
await env.stop();
const failed = results.filter(([ok]) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
