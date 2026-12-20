// Installable-app support, shared by the customer site and the staff app:
// registers the service worker and offers an "Install" button where the phone allows it.
import { BASE, h } from './dom.js';

const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
if ('serviceWorker' in navigator && (location.protocol === 'https:' || local)) {
  addEventListener('load', () => { navigator.serviceWorker.register(`${BASE}/sw.js`, { scope: `${BASE}/` }).catch(() => {}); });
}

let prompt = null; // Chrome/Android hands us this when the app is installable
const redraws = new Set();
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); prompt = e; redraws.forEach((f) => f()); });
addEventListener('appinstalled', () => { prompt = null; redraws.forEach((f) => f()); });

export const isInstalled = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** A small "put this on your home screen" box. Empty (hidden) when installing is not possible or already done. */
export function installBox(what = 'app') {
  const box = h('div', { class: 'install-box', hidden: true });
  const draw = () => {
    box.replaceChildren();
    if (isInstalled() || (!prompt && !isIos())) { box.hidden = true; return; }
    if (prompt) {
      const btn = h('button', { class: 'btn btn-small', type: 'button' }, `Add the ${what} to your home screen`);
      btn.addEventListener('click', async () => {
        const p = prompt;
        prompt = null;
        draw();
        try { await p.prompt(); await p.userChoice; } catch { /* dismissed */ }
      });
      box.append(btn);
    } else {
      box.append(h('p', null, `To keep the ${what} on your phone: tap the Share button, then "Add to Home Screen".`));
    }
    box.hidden = false;
  };
  redraws.add(draw);
  draw();
  return box;
}
