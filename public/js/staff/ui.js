import { h } from '../dom.js';

/** Short message at the bottom of the screen. kind: '' | 'good' | 'bad' */
export function toast(message, kind = '') {
  const region = document.getElementById('toasts');
  if (!region) return;
  const el = h('div', { class: `toast ${kind}` }, message);
  region.append(el);
  setTimeout(() => el.remove(), kind === 'bad' ? 7000 : 4000);
}

/** Labelled form field. input is an element; error text goes in the .error line. */
export function field(id, label, input, { hint, error } = {}) {
  input.id = id;
  return h('div', { class: 'field' },
    h('label', { for: id }, label),
    input,
    hint && h('div', { class: 'hint' }, hint),
    h('div', { class: 'error', id: `${id}-err` }, error || ''));
}

/** Run an async action on a button: disables it, shows busy text, always re-enables. */
export async function busy(button, busyText, fn) {
  const text = button.textContent;
  button.disabled = true;
  button.textContent = busyText;
  try { return await fn(); } finally { button.disabled = false; button.textContent = text; }
}

/** A button that needs a second tap to confirm. First tap changes the label for 4 seconds. */
export function confirmButton({ label, confirmLabel, cls = 'btn btn-ghost btn-small', onConfirm }) {
  let armed = false;
  let timer;
  const b = h('button', { class: cls, type: 'button' }, label);
  b.addEventListener('click', async () => {
    if (!armed) {
      armed = true;
      b.textContent = confirmLabel;
      b.classList.add('armed');
      timer = setTimeout(reset, 4000);
      return;
    }
    clearTimeout(timer);
    reset();
    await onConfirm(b);
  });
  function reset() { armed = false; b.textContent = label; b.classList.remove('armed'); }
  return b;
}

export const telHref = (phone) => `tel:${phone}`;
export const whatsappHref = (phone) => `https://wa.me/${String(phone).replace(/\D/g, '')}`;
