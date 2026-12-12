import { logAlert } from './log.js';

/**
 * WhatsApp Cloud API. Sends the pre-approved template WHATSAPP_TEMPLATE_NAME with ONE body
 * parameter ({{1}}) holding the message text.
 */
export function createWhatsappProvider({ pool, config, fetchImpl = globalThis.fetch }) {
  const w = config.whatsapp;
  return {
    name: 'whatsapp',
    async send({ to, text, template, vars = {} }) {
      const payload = { text, vars };
      if (!to) {
        await logAlert(pool, { channel: 'whatsapp', to, template, payload, status: 'skipped', error: 'no recipient phone' });
        return { status: 'skipped' };
      }
      if (!w.token || !w.phoneNumberId || !w.templateName) {
        await logAlert(pool, { channel: 'whatsapp', to, template, payload, status: 'failed', error: 'WhatsApp credentials not configured' });
        return { status: 'failed', error: 'not configured' };
      }
      try {
        const res = await fetchImpl(`${w.baseUrl}/${w.apiVersion}/${w.phoneNumberId}/messages`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${w.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: to.replace(/^\+/, ''),
            type: 'template',
            template: {
              name: w.templateName,
              language: { code: w.languageCode },
              components: [{ type: 'body', parameters: [{ type: 'text', text }] }],
            },
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) throw new Error(`WhatsApp HTTP ${res.status}`);
        await logAlert(pool, { channel: 'whatsapp', to, template, payload, status: 'sent' });
        return { status: 'sent' };
      } catch (e) {
        await logAlert(pool, { channel: 'whatsapp', to, template, payload, status: 'failed', error: e.message });
        return { status: 'failed', error: e.message };
      }
    },
  };
}
