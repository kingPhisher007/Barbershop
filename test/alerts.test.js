import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadConfig, assertProductionConfig } from '../src/config.js';
import { createAlerts, renderTemplate } from '../src/services/alerts/index.js';
import { EventHub } from '../src/services/events.js';
import { normalizePhone } from '../src/middleware/phone.js';

const fakePool = () => {
  const rows = [];
  return { rows, query: async (_sql, p) => { rows.push({ channel: p[0], to: p[1], template: p[2], status: p[4], error: p[5] }); } };
};

describe('phone normaliser', () => {
  it('accepts local and international forms', () => {
    assert.equal(normalizePhone('0241234567'), '+233241234567');
    assert.equal(normalizePhone('+233241234567'), '+233241234567');
    assert.equal(normalizePhone(' 024-123 4567 '), '+233241234567');
  });
  it('rejects junk', () => {
    for (const x of ['', '123', '+2330241234567', '024123456', '02412345678', '+14155550123', null, 42, 'abc']) assert.equal(normalizePhone(x), null, String(x));
  });
});

describe('config', () => {
  it('refuses a default or short JWT secret in production only', () => {
    assert.throws(() => assertProductionConfig(loadConfig({ NODE_ENV: 'production' })));
    assert.throws(() => assertProductionConfig(loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'short' })));
    const good = { NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(40), OWNER_PASSWORD: 'a-long-password', PUBLIC_URL: 'https://example.com/' };
    assert.doesNotThrow(() => assertProductionConfig(loadConfig(good)));
    assert.equal(loadConfig(good).publicUrl, 'https://example.com');
    assert.throws(() => assertProductionConfig(loadConfig({ ...good, OWNER_PASSWORD: 'short' })), /OWNER_PASSWORD/);
    assert.throws(() => assertProductionConfig(loadConfig({ ...good, PUBLIC_URL: '' })), /PUBLIC_URL/);
    assert.doesNotThrow(() => assertProductionConfig(loadConfig({ NODE_ENV: 'development' })));
    assert.throws(() => loadConfig({ ALERT_PROVIDER: 'pigeon' }));
  });
});

describe('alerts', () => {
  const vars = { customer: 'Ama', service: 'Haircut', date: '2030-01-08', time: '9:00 AM', name: 'Ama', barber: 'Kojo', arrive_by: '8:55 AM' };

  it('renders every template', () => {
    for (const t of ['booking_requested', 'booking_confirmed', 'booking_declined', 'you_are_next', 'booking_cancelled', 'booking_forwarded', 'booking_rescheduled', 'booking_removed', 'booking_moved', 'booking_cancelled_by_shop']) {
      assert.ok(renderTemplate(t, { ...vars, shop: 'S' }).length > 10);
    }
    assert.throws(() => renderTemplate('nope'));
  });

  it('customer texts name the shop and link to the booking', async () => {
    const sent = [];
    const config = { ...loadConfig({ PUBLIC_URL: 'https://example.com' }), basePath: '/kojo-cuts' };
    const a = createAlerts({ config, pool: fakePool(), provider: { send: async (m) => { sent.push(m); return { status: 'sent' }; } } });
    await a.notify('booking_confirmed', '+233241234567', { ...vars, when: 'Tue 8 Jan at 9:00 AM', shop: 'Kojo Cuts', path: '/b/abcdefghijklmnop' });
    assert.match(sent[0].text, /^Kojo Cuts: .*Tue 8 Jan at 9:00 AM.* https:\/\/example\.com\/kojo-cuts\/b\/abcdefghijklmnop$/);
    assert.ok(sent[0].text.length <= 160, `one SMS, got ${sent[0].text.length}`);
  });

  it('messages count as on only with a real provider and its credentials', () => {
    assert.equal(loadConfig({}).messagesOn, false);
    assert.equal(loadConfig({ ALERT_PROVIDER: 'hubtel' }).messagesOn, false);
    assert.equal(loadConfig({ ALERT_PROVIDER: 'hubtel', HUBTEL_CLIENT_ID: 'a', HUBTEL_CLIENT_SECRET: 'b', HUBTEL_SENDER_ID: 'c' }).messagesOn, true);
  });

  it('declined text carries the reason only when there is one', () => {
    assert.match(renderTemplate('booking_declined', { ...vars, reason: 'Fully booked' }), /Reason: Fully booked/);
    assert.doesNotMatch(renderTemplate('booking_declined', vars), /Reason/);
  });

  it('console provider logs sent / skipped', async () => {
    const pool = fakePool();
    const a = createAlerts({ config: loadConfig({ NODE_ENV: 'test' }), pool });
    assert.equal((await a.notify('booking_requested', '+233241234567', vars)).status, 'sent');
    assert.equal((await a.notify('booking_requested', null, vars)).status, 'skipped');
    assert.deepEqual(pool.rows.map((r) => r.status), ['sent', 'skipped']);
  });

  it('never throws, even when the provider or template is broken', async () => {
    const a = createAlerts({ config: loadConfig({}), pool: fakePool(), provider: { send: async () => { throw new Error('x'); } } });
    assert.equal((await a.notify('booking_requested', '+233241234567', vars)).status, 'failed');
    assert.equal((await a.notify('unknown_template', '+233241234567', vars)).status, 'failed');
  });

  it('hubtel provider calls the API with basic auth and logs; failures are logged not thrown', async () => {
    const pool = fakePool();
    const calls = [];
    const config = loadConfig({ ALERT_PROVIDER: 'hubtel', HUBTEL_CLIENT_ID: 'id', HUBTEL_CLIENT_SECRET: 'sec', HUBTEL_SENDER_ID: 'Barber' });
    let ok = true;
    const fetchImpl = async (url, init) => { calls.push({ url, init }); return { ok, status: ok ? 200 : 500 }; };
    const a = createAlerts({ config, pool, fetchImpl });
    assert.equal((await a.notify('booking_requested', '+233241234567', vars)).status, 'sent');
    assert.match(calls[0].url, /\/v1\/messages\/send$/);
    assert.equal(JSON.parse(calls[0].init.body).To, '233241234567');
    assert.match(calls[0].init.headers.Authorization, /^Basic /);
    ok = false;
    assert.equal((await a.notify('booking_requested', '+233241234567', vars)).status, 'failed');
    assert.deepEqual(pool.rows.map((r) => r.status), ['sent', 'failed']);
  });

  it('hubtel/whatsapp without credentials fail softly without touching the network', async () => {
    const pool = fakePool();
    const fetchImpl = async () => { throw new Error('network must not be used'); };
    for (const provider of ['hubtel', 'whatsapp']) {
      const a = createAlerts({ config: loadConfig({ ALERT_PROVIDER: provider }), pool, fetchImpl });
      assert.equal((await a.notify('booking_requested', '+233241234567', vars)).status, 'failed');
    }
  });

  it('whatsapp provider posts a template message', async () => {
    const pool = fakePool();
    const calls = [];
    const config = loadConfig({ ALERT_PROVIDER: 'whatsapp', WHATSAPP_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '123', WHATSAPP_TEMPLATE_NAME: 'barber_alert' });
    const a = createAlerts({ config, pool, fetchImpl: async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200 }; } });
    assert.equal((await a.notify('you_are_next', '+233241234567', vars)).status, 'sent');
    const b = JSON.parse(calls[0].init.body);
    assert.equal(b.template.name, 'barber_alert');
    assert.equal(b.to, '233241234567');
    assert.match(calls[0].url, /\/123\/messages$/);
  });
});

describe('EventHub filtering', () => {
  const fakeRes = () => {
    const w = [];
    return { w, status() { return this; }, set() { return this; }, flushHeaders() {}, write(x) { w.push(x); }, on() {}, end() {} };
  };
  const fakeReq = () => ({ on() {} });

  it('barbers get only their own events; clerks and admins get all; barberId-less events go to clerk/admin only', () => {
    const hub = new EventHub({ heartbeatMs: 1e6 });
    const k = fakeRes(); const y = fakeRes(); const c = fakeRes(); const ad = fakeRes();
    hub.connect(fakeReq(), k, { id: 1, role: 'barber', barberId: 10 });
    hub.connect(fakeReq(), y, { id: 2, role: 'barber', barberId: 11 });
    hub.connect(fakeReq(), c, { id: 3, role: 'clerk', barberId: null });
    hub.connect(fakeReq(), ad, { id: 4, role: 'admin', barberId: null });
    hub.publish('booking_requested', { booking_id: 1 }, { barberId: 10 });
    hub.publish('queue_changed', {}, {});
    const got = (r) => r.w.filter((x) => x.startsWith('event:')).map((x) => x.split('\n')[0]);
    assert.deepEqual(got(k), ['event: booking_requested']);
    assert.deepEqual(got(y), []);
    assert.deepEqual(got(c), ['event: booking_requested', 'event: queue_changed']);
    assert.deepEqual(got(ad), ['event: booking_requested', 'event: queue_changed']);
    assert.match(k.w.find((x) => x.startsWith('event:')), /data: \{"booking_id":1\}/);
    hub.close();
  });
});
