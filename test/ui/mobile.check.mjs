// Browser check of the phone sizes. Not part of `npm test` (no *.test.js name).
// Needs Playwright with Chromium and the same Postgres binaries as the tests:
//   PG_BIN=/usr/bin node test/ui/mobile.check.mjs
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

/** What is wrong with this page for a thumb, or an empty list. */
const audit = (page) => page.evaluate(() => {
  const out = [];
  const name = (el) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/)[0] : ''} "${(el.textContent || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 24)}"`;
  const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`scrolls sideways (${document.documentElement.scrollWidth} > ${innerWidth})`);
  for (const el of document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, [role=tab]')) {
    if (!visible(el) || el.matches('.visually-hidden')) continue; // a hidden file input behind a big photo button
    const cs = getComputedStyle(el);
    if (el.tagName === 'A' && cs.display === 'inline') continue; // a link inside a sentence
    let box = el.getBoundingClientRect();
    if (el.matches('input[type=checkbox], input[type=radio]')) { const l = el.closest('label'); if (l) box = l.getBoundingClientRect(); }
    if (Math.min(box.width, box.height) < 43.5) out.push(`small target ${Math.round(box.width)}x${Math.round(box.height)}: ${name(el)}`);
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && !/checkbox|radio|file|submit|button/.test(el.type) && Number.parseFloat(cs.fontSize) < 16) out.push(`font under 16px (phones zoom in on focus): ${name(el)} ${cs.fontSize}`);
    const r = el.getBoundingClientRect();
    // .tabs and .day-strip scroll sideways on purpose
    if (r.right > innerWidth + 1 && !el.closest('.tabs, .day-strip')) out.push(`runs off the right edge: ${name(el)}`);
  }
  return [...new Set(out)];
});
const findings = [];
async function sweep(label, page, url, prep) {
  await page.goto(`${env.baseUrl}${url}`, { waitUntil: 'domcontentloaded' });
  if (prep) await prep(page);
  await page.waitForTimeout(500);
  for (const f of await audit(page)) findings.push(`${label} ${url}: ${f}`);
}
const kojoId = await env.barberId('kojo');
for (const [phone, size] of Object.entries(PHONES)) {
  const cust = await newPage(size);
  for (const url of ['/', '/book', `/barber/${kojoId}`, '/bookings']) await sweep(phone, cust, url, (p) => p.locator('footer').waitFor());
  for (const who of ['clerk', 'kojo', 'admin']) {
    const p = await newPage(size);
    await login(p, who);
    await p.waitForTimeout(600);
    const tabs = await p.locator('.tab').count();
    findings.push(...(await audit(p)).map((f) => `${phone} ${who} home: ${f}`));
    for (let i = 1; i < tabs; i++) {
      await p.locator('.tab').nth(i).click();
      await p.waitForTimeout(500);
      const label = (await p.locator('.tab').nth(i).textContent()).trim();
      findings.push(...(await audit(p)).map((f) => `${phone} ${who} ${label} tab: ${f}`));
    }
  }
  const anon = await newPage(size);
  await sweep(phone, anon, '/staff/login');
}
console.log(findings.join('\n'));
await check('no phone-size problems on any customer or staff screen', async () => expect(findings.length === 0, `${findings.length} problems:\n     ` + findings.slice(0, 40).join('\n     ')));
await check('no script errors', async () => expect(errors.length === 0, errors.join(' | ')));

await browser.close();
await env.stop();
const failed = results.filter(([ok]) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
