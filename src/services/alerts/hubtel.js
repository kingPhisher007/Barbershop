import { logAlert } from './log.js';

/** Hubtel SMS (https://developers.hubtel.com). Credentials from HUBTEL_* env. */
export function createHubtelProvider({ pool, config, fetchImpl = globalThis.fetch }) {
  const h = config.hubtel;
  return {
    name: 'hubtel',
    async send({ to, text, template, vars = {} }) {
      const payload = { text, vars };
      if (!to) {
        await logAlert(pool, { channel: 'hubtel', to, template, payload, status: 'skipped', error: 'no recipient phone' });
        return { status: 'skipped' };
      }
      if (!h.clientId || !h.clientSecret || !h.from) {
        await logAlert(pool, { channel: 'hubtel', to, template, payload, status: 'failed', error: 'Hubtel credentials not configured' });
        return { status: 'failed', error: 'not configured' };
      }
      try {
        const auth = Buffer.from(`${h.clientId}:${h.clientSecret}`).toString('base64');
        const res = await fetchImpl(`${h.baseUrl}/v1/messages/send`, {
          method: 'POST',
          headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ From: h.from, To: to.replace(/^\+/, ''), Content: text }),
          signal: AbortSignal.timeout(8000),
        });
        const reply = String(await res.text?.().catch(() => '') ?? '').slice(0, 300); // kept in the log: it has Hubtel's message id, or its reason
        if (!res.ok) throw new Error(`Hubtel HTTP ${res.status} ${reply}`.trim());
        await logAlert(pool, { channel: 'hubtel', to, template, payload: { ...payload, reply }, status: 'sent' });
        return { status: 'sent' };
      } catch (e) {
        await logAlert(pool, { channel: 'hubtel', to, template, payload, status: 'failed', error: e.message });
        return { status: 'failed', error: e.message };
      }
    },
  };
}
