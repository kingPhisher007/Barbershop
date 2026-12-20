// The HTML shells and app manifests, filled in per shop: its name and the path it lives under (/kojo-cuts).
import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`./pages/${name}`, import.meta.url), 'utf8');
const PAGES = { shop: read('shop.html'), staff: read('staff.html'), owner: read('owner.html'), message: read('message.html') };
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

/** Fill {{name}} placeholders; every value is escaped. */
export function renderPage(name, vars = {}) {
  return PAGES[name].replace(/\{\{(\w+)\}\}/g, (_, k) => escapeHtml(vars[k] ?? ''));
}

export function sendPage(res, name, vars, status = 200) {
  res.status(status).set('Cache-Control', 'no-cache').type('html').send(renderPage(name, vars));
}

const png = (file, size, purpose = 'any') => ({ src: `/icons/${file}`, sizes: `${size}x${size}`, type: 'image/png', purpose });
const look = { display: 'standalone', background_color: '#0B0A09', theme_color: '#0B0A09' };
const short = (name) => (name.length <= 12 ? name : name.slice(0, 12).trim());

export const customerManifest = (name, base) => ({
  name, short_name: short(name), id: `${base}/`, start_url: `${base}/`, scope: `${base}/`, orientation: 'portrait', ...look,
  icons: [png('icon-192.png', 192), png('icon-512.png', 512), png('icon-maskable-512.png', 512, 'maskable')],
  shortcuts: [['Book now', '/book'], ['My bookings', '/bookings']].map(([label, url]) => ({ name: label, url: base + url, icons: [png('icon-192.png', 192)] })),
});

export const staffManifest = (name, base) => ({
  name: `${name} staff`, short_name: 'Shop desk', id: `${base}/staff/`, start_url: `${base}/staff/`, scope: `${base}/staff/`, ...look,
  icons: [png('staff-icon-192.png', 192), png('staff-icon-512.png', 512), png('staff-icon-maskable-512.png', 512, 'maskable')],
});
