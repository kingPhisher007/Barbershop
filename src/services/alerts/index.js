// Alert service. Provider interface: `send({to, text, template, vars}) -> {status:'sent'|'failed'|'skipped'}`.
// Providers log to alerts_log themselves and never throw; this wrapper also swallows anything unexpected.
//
//   const alerts = createAlerts({config, pool});
//   await alerts.notify('booking_confirmed', '+233241234567', {name:'Ama', barber:'Kojo', date:'2026-12-10', time:'10:15 AM', arrive_by:'10:10 AM'});
import { createConsoleProvider } from './console.js';
import { createHubtelProvider } from './hubtel.js';
import { createWhatsappProvider } from './whatsapp.js';

// Kept short and plain: an SMS is billed per 160 characters. `when` is like "Tue 8 Jan at 9:00 AM"; `link` may be empty.
const withLink = (text, link) => (link ? `${text} ${link}` : text);
const because = (v) => (v.reason ? ` Reason: ${v.reason}.` : '');

export const TEMPLATES = {
  // to the shop's alert phone: someone is waiting for an answer
  booking_requested: (v) => withLink(`New request: ${v.customer}, ${v.service} with ${v.barber}, ${v.when}. Confirm it on the shop desk:`, v.link),
  // to barber
  booking_forwarded: (v) => `${v.shop}: new booking, ${v.customer}, ${v.service}, ${v.when}.`,
  booking_moved: (v) => `${v.shop}: ${v.customer}'s booking is now ${v.when}.`,
  booking_removed: (v) => `${v.shop}: ${v.customer}'s booking on ${v.when} was moved or cancelled.`,
  booking_cancelled: (v) => `${v.shop}: ${v.customer} cancelled their booking on ${v.when}.`,
  // to customer
  booking_confirmed: (v) => withLink(`${v.shop}: hi ${v.name}, you are booked with ${v.barber}, ${v.when}. Please arrive by ${v.arrive_by}.`, v.link),
  booking_declined: (v) => withLink(`${v.shop}: sorry ${v.name}, ${v.barber} cannot take ${v.when}.${because(v)} Please pick another time.`, v.link),
  booking_rescheduled: (v) => withLink(`${v.shop}: hi ${v.name}, your booking has moved to ${v.when} with ${v.barber}. Please arrive by ${v.arrive_by}.`, v.link),
  booking_cancelled_by_shop: (v) => `${v.shop}: sorry ${v.name}, your booking with ${v.barber} on ${v.when} was cancelled.${because(v)}`,
  you_are_next: (v) => `${v.shop}: hi ${v.name}, you're next with ${v.barber}. Please come to the shop now.`,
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
        const link = vars.path && config.publicUrl ? config.publicUrl + config.basePath + vars.path : '';
        const text = renderTemplate(template, { ...vars, shop: vars.shop || config.shopName, link });
        return await this.send({ to, text, template, vars });
      } catch (e) {
        console.error('[alerts] notify failed:', e.message);
        return { status: 'failed', error: e.message };
      }
    },
  };
}
