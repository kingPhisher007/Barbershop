import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { startTestEnv } from './helpers.js';

let env;
const PUBLIC = new URL('../public/', import.meta.url).pathname;
const get = (url, headers = {}) => fetch(env.baseUrl + url, { headers });
const text = async (url) => (await get(url)).text();

before(async () => { env = await startTestEnv(); });
after(() => env.stop());

/** PNG width/height from the IHDR chunk. */
const pngSize = (buf) => ({ w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) });

const MANIFESTS = [
  ['/manifest.webmanifest', { scope: '/', start_url: '/' }],
  ['/manifest-staff.webmanifest', { scope: '/staff/', start_url: '/staff/' }],
];

describe('web app manifests', () => {
  for (const [url, want] of MANIFESTS) {
    it(`${url} is installable`, async () => {
      const res = await get(url);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type'), /manifest\+json|application\/json/);
      const m = await res.json();
      assert.ok(m.name && m.short_name && m.short_name.length <= 12, 'names');
      assert.equal(m.display, 'standalone');
      assert.equal(m.scope, want.scope);
      assert.equal(m.start_url, want.start_url);
      assert.equal(m.theme_color, '#0B0A09');
      assert.equal(m.background_color, '#0B0A09');
      const sizes = m.icons.map((i) => `${i.sizes}:${i.purpose || 'any'}`);
      assert.ok(sizes.includes('192x192:any') && sizes.includes('512x512:any') && sizes.includes('512x512:maskable'), sizes.join());
      for (const icon of m.icons) {
        const r = await get(icon.src);
        assert.equal(r.status, 200, icon.src);
        assert.equal(r.headers.get('content-type'), 'image/png');
        const { w, h } = pngSize(Buffer.from(await r.arrayBuffer()));
        assert.equal(`${w}x${h}`, icon.sizes, icon.src);
      }
    });
  }

  it('the two apps have different names and icons, so both can sit on one home screen', async () => {
    const [a, b] = await Promise.all(MANIFESTS.map(async ([u]) => (await get(u)).json()));
    assert.notEqual(a.name, b.name);
    assert.notEqual(a.icons[0].src, b.icons[0].src);
  });
});

describe('page heads', () => {
  for (const [url, manifest] of [['/', '/manifest.webmanifest'], ['/staff/login', '/manifest-staff.webmanifest']]) {
    it(`${url} links the manifest, icons and phone settings`, async () => {
      const html = await text(url);
      assert.ok(html.includes(`rel="manifest" href="${manifest}"`), 'manifest link');
      assert.match(html, /name="viewport" content="[^"]*viewport-fit=cover/);
      assert.match(html, /rel="apple-touch-icon" href="\/icons\/[^"]*180[^"]*\.png"/);
      assert.match(html, /name="apple-mobile-web-app-capable" content="yes"/);
      assert.match(html, /name="theme-color" content="#0B0A09"/);
      assert.match(html, /name="color-scheme" content="dark"/);
      const entry = html.match(/<script type="module" src="([^"]+)"/)[1];
      assert.match(await text(entry), /import \{[^}]*\} from '(\.\.?)\/pwa\.js'/, 'the entry script loads the service worker');
      assert.ok(!/<link[^>]*fonts\.googleapis\.com\/css2/.test(html), 'the Google font stylesheet must not block the first paint');
    });
  }
});

describe('service worker', () => {
  it('is served fresh, as JavaScript, and may control the whole site', async () => {
    const res = await get('/sw.js');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /javascript/);
    assert.match(res.headers.get('cache-control'), /no-cache|max-age=0/);
    assert.equal(res.headers.get('service-worker-allowed'), '/');
  });

  it('precaches only files that exist, and covers the shell, the offline page and every script', async () => {
    const src = await text('/sw.js');
    const list = JSON.parse(/const PRECACHE = (\[[\s\S]*?\]);/.exec(src)[1]);
    for (const u of ['/', '/staff/', '/offline.html', '/css/app.css', '/css/staff.css', '/js/app.js', '/js/staff/main.js', '/js/pwa.js']) assert.ok(list.includes(u), u);
    for (const u of list) assert.equal((await get(u)).status, 200, u);
  });

  it('never caches live data: API calls and the live stream go straight to the network', async () => {
    const src = await text('/sw.js');
    assert.match(src, /pathname\.startsWith\('\/api\/'\)\) return;/);
  });

  it('has an offline page that works without any other file', async () => {
    const html = await text('/offline.html');
    assert.match(html, /offline/i);
    assert.ok(!/<link[^>]*stylesheet/.test(html) && !/<script[^>]*src=/.test(html), 'self-contained');
  });
});

describe('script preloading', () => {
  /** Every module an entry file reaches through static imports. */
  function graph(entry) {
    const seen = new Set();
    const walk = (file) => {
      for (const m of readFileSync(path.join(PUBLIC, file), 'utf8').matchAll(/^import[^'"]*['"](\.{1,2}\/[^'"]+)['"]/gm)) {
        const dep = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1]));
        if (!seen.has(dep)) { seen.add(dep); walk(dep); }
      }
    };
    walk(entry);
    return seen;
  }
  for (const [page, entry] of [['/', 'js/app.js'], ['/staff/login', 'js/staff/main.js']]) {
    it(`${page} preloads exactly the modules its entry script imports, so they download together`, async () => {
      const html = await text(page);
      const preloaded = new Set([...html.matchAll(/<link rel="modulepreload" href="\/([^"]+)"/g)].map((m) => m[1]));
      assert.deepEqual([...preloaded].sort(), [...graph(entry)].sort());
    });
  }
});

describe('speed on slow phones', () => {
  it('compresses scripts and styles', async () => {
    for (const u of ['/css/app.css', '/js/app.js', '/']) {
      const res = await get(u, { 'accept-encoding': 'gzip' });
      assert.equal(res.headers.get('content-encoding'), 'gzip', u);
    }
  });

  it('does not compress the live stream, which would hold updates back', async () => {
    const cookie = await env.staffCookie('clerk');
    const ctl = new AbortController();
    const res = await fetch(env.baseUrl + '/api/events', { headers: { cookie, 'accept-encoding': 'gzip' }, signal: ctl.signal });
    assert.equal(res.headers.get('content-type')?.split(';')[0], 'text/event-stream');
    assert.equal(res.headers.get('content-encoding'), null);
    ctl.abort();
  });

  it('lets phones keep uploaded photos for a long time (their names never repeat)', async () => {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(path.join(env.config.uploadDir, 'cache-test.png'), Buffer.from('x'));
    const res = await get('/uploads/cache-test.png');
    assert.match(res.headers.get('cache-control'), /max-age=\d{6,}.*immutable/);
  });

  it('keeps page HTML revalidating so a new release is picked up', async () => {
    const res = await get('/');
    assert.match(res.headers.get('cache-control') || 'no-cache', /no-cache|max-age=0|must-revalidate/);
  });
});
