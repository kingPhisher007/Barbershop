// Alert service. Provider interface: `send({to, text, template, vars}) -> {status:'sent'|'failed'|'skipped'}`.
// Providers log to alerts_log themselves and never throw; this wrapper also swallows anything unexpected.
//
//   const alerts = createAlerts({config, pool});
//   await alerts.notify('booking_confirmed', '+233241234567', {name:'Ama', barber:'Kojo', date:'2026-12-10', time:'10:15 AM', arrive_by:'10:10 AM'});
import { createConsoleProvider } from './console.js';
import { createHubtelProvider } from './hubtel.js';
import { createWhatsappProvider } from './whatsapp.js';

export const TEMPLATES = {
  // to barber
  booking_requested: (v) => `New booking request: ${v.customer} for ${v.service} on ${v.date} at ${v.time}. Open the app to confirm or decline.`,
  // to customer
  booking_confirmed: (v) => `Hi ${v.name}, your booking with ${v.barber} on ${v.date} at ${v.time} is confirmed. Please arrive by ${v.arrive_by}. You pay in the shop after your cut.`,
  booking_declined: (v) => `Hi ${v.name}, sorry, ${v.barber} cannot take your booking on ${v.date} at ${v.time}. Please pick another time.`,
  you_are_next: (v) => `Hi ${v.name}, you're next with ${v.barber} at ${v.shop}. Please come to the shop now.`,
  // to barber when the customer cancels
  booking_cancelled: (v) => `${v.customer} cancelled their booking on ${v.date} at ${v.time}.`,
};

export function renderTemplate(template, vars = {}) {
  const fn = TEMPLATES[template];
  if (!fn) throw new Error(`unknown alert template: ${template}`);
  return fn(vars);
}

export function createProvider(config, pool, fetchImpl) {
  switch (config.alertProvider) {
    case 'hubtel':
      return createHubtelProvider({ pool, config, fetchImpl });
    case 'whatsapp':
      return createWhatsappProvider({ pool, config, fetchImpl });
    default:
      return createConsoleProvider({ pool, silent: config.nodeEnv === 'test' });
  }
}

export function createAlerts({ config, pool, provider, fetchImpl }) {
  const p = provider ?? createProvider(config, pool, fetchImpl);
  return {
    provider: p,
    /** Low level: send already-rendered text. Never throws. */
    async send(msg) {
      try {
        return (await p.send(msg)) ?? { status: 'sent' };
      } catch (e) {
        console.error('[alerts] provider threw:', e.message);
        return { status: 'failed', error: e.message };
      }
    },
    /** Render a template and send it. Never throws. `to` may be null (logged as skipped). */
    async notify(template, to, vars = {}) {
      try {
        const text = renderTemplate(template, { shop: config.shopName, ...vars });
        return await this.send({ to, text, template, vars });
      } catch (e) {
        console.error('[alerts] notify failed:', e.message);
        return { status: 'failed', error: e.message };
      }
    },
  };
}
