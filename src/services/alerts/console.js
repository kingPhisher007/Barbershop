import { logAlert } from './log.js';

/** Default provider: prints the message and records it in alerts_log. No network. */
export function createConsoleProvider({ pool, silent = false } = {}) {
  return {
    name: 'console',
    async send({ to, text, template, vars = {} }) {
      const status = to ? 'sent' : 'skipped';
      if (!silent) console.log(`[alert:${template}] -> ${to ?? '(no phone)'}: ${text}`);
      await logAlert(pool, { channel: 'console', to, template, payload: { text, vars }, status, error: to ? null : 'no recipient phone' });
      return { status };
    },
  };
}
