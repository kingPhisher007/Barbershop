// Live updates from the server (Server-Sent Events). The browser reconnects by itself; after a reconnect we ask for a full refresh,
// because events sent while we were offline are gone. A slow poll covers anything else.
import { BASE } from '../dom.js';

let indicator = null;

export function attachIndicator(el) { indicator = el; }

function show(state) {
  if (!indicator) return;
  indicator.dataset.state = state;
  indicator.textContent = state === 'live' ? 'Live' : state === 'connecting' ? 'Connecting' : 'Offline, retrying';
}

/** onChange(eventName, data) is called for every server event and once as ('resync') after a reconnect. Returns a stop function. */
export function connectLive(onChange, { pollMs = 60000 } = {}) {
  let es;
  let opened = false;
  let timer;
  show('connecting');
  try {
    es = new EventSource(`${BASE}/api/events`);
  } catch {
    show('offline');
  }
  if (es) {
    es.onopen = () => {
      if (opened) onChange('resync', {});
      opened = true;
      show('live');
    };
    es.onerror = () => show(es.readyState === EventSource.CLOSED ? 'offline' : 'connecting');
    for (const name of ['booking_requested', 'booking_forwarded', 'booking_updated', 'queue_changed']) {
      es.addEventListener(name, (ev) => {
        let data = {};
        try { data = JSON.parse(ev.data); } catch { /* ignore malformed */ }
        onChange(name, data);
      });
    }
  }
  timer = setInterval(() => { if (!document.hidden) onChange('poll', {}); }, pollMs);
  return () => { es?.close(); clearInterval(timer); show('connecting'); };
}
