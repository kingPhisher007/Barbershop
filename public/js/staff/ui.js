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

/** Copy text, and say so. */
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied', 'good'); } catch { toast('Could not copy. Select the text and copy it.', 'bad'); }
}

/** A first password that is easy to read out: no look-alike characters. */
export function suggestPassword() {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  const pick = [...crypto.getRandomValues(new Uint32Array(12))].map((n) => letters[n % letters.length]).join('');
  return `${pick.slice(0, 4)}-${pick.slice(4, 8)}-${pick.slice(8)}`;
}

/** A form whose submit shows errors under the right field, or above the button. `fields`: {apiName: elementId}. */
export function simpleForm({ cls = 'form-card', body, label, busyLabel = 'Saving', fields = {}, onSubmit }) {
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const submit = h('button', { class: 'btn btn-small', type: 'submit' }, label);
  const form = h('form', { class: cls, novalidate: true }, body, error, submit);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.hidden = true;
    for (const el of form.querySelectorAll('.error')) el.textContent = '';
    await busy(submit, busyLabel, async () => {
      try { await onSubmit(form); } catch (err) {
        const line = fields[err.field] && form.querySelector(`#${CSS.escape(fields[err.field])}-err`);
        if (line) { line.textContent = err.message; form.querySelector(`#${CSS.escape(fields[err.field])}`)?.focus(); } else { error.textContent = err.message; error.hidden = false; }
      }
    });
  });
  return form;
}

export const telHref = (phone) => `tel:${phone}`;
export const whatsappHref = (phone) => `https://wa.me/${String(phone).replace(/\D/g, '')}`;
