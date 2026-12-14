// Regenerates public/icons/*.png (and icon.svg) from the barber-pole drawing below.
// Needs Playwright with Chromium:  node scripts/make-icons.mjs
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = new URL('../public/icons/', import.meta.url).pathname;

const RED = '#8C2A22', PAPER = '#F2EBDD', BLUE = '#1F3A5F', INK = '#0B0A09', BRASS = '#C9A24B';

/** The pole sits inside the central 60% so round and squircle masks never cut it. */
function svg({ bg, cap, rounded }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <clipPath id="body"><rect x="196" y="132" width="120" height="248" rx="6"/></clipPath>
    <pattern id="stripes" width="84" height="84" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
      <rect width="84" height="84" fill="${PAPER}"/><rect width="28" height="84" fill="${RED}"/><rect x="56" width="28" height="84" fill="${BLUE}"/>
    </pattern>
  </defs>
  <rect width="512" height="512" ${rounded ? 'rx="112"' : ''} fill="${bg}"/>
  <rect x="196" y="132" width="120" height="248" rx="6" fill="url(#stripes)" clip-path="url(#body)"/>
  <rect x="186" y="104" width="140" height="34" rx="14" fill="${cap}"/>
  <rect x="186" y="374" width="140" height="34" rx="14" fill="${cap}"/>
  <circle cx="256" cy="86" r="16" fill="${cap}"/>
</svg>`;
}

const SETS = {
  '': { bg: INK, cap: BRASS },            // customer site: dark with a brass cap
  'staff-': { bg: BRASS, cap: INK },      // staff app: brass with a dark cap, so the two apps tell apart on a home screen
};
const FILES = [['192', 192, true], ['512', 512, true], ['maskable-512', 512, false], ['apple-180', 180, false]];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [prefix, colours] of Object.entries(SETS)) {
  if (prefix === '') writeFileSync(path.join(OUT, 'icon.svg'), svg({ ...colours, rounded: true }));
  for (const [name, size, rounded] of FILES) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg({ ...colours, rounded })}`);
    await page.screenshot({ path: path.join(OUT, `${prefix}icon-${name}.png`), omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
  }
}
await browser.close();
console.log('icons written to', OUT);
