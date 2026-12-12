import { api } from '../api.js';
import { fill, h, icon } from '../dom.js';
import { hoursLines } from '../format.js';

const safeImage = (url) => (typeof url === 'string' && url.startsWith('/uploads/') ? url : null);

export async function barberView(root, { params, setTitle }) {
  const id = params[0];
  const [{ barber, portfolio, hours }, { barbers }] = await Promise.all([api.barber(id), api.barbers()]);
  const listed = barbers.find((b) => b.id === barber.id);
  const first = barber.display_name.split(' ')[0];
  setTitle(barber.display_name);

  const photos = portfolio.map((p) => ({ src: safeImage(p.url), caption: p.caption })).filter((p) => p.src);

  const main = h('div', { class: 'profile-main' },
    barber.bio && h('div', null, h('h2', null, 'About'), h('p', { class: 'bio' }, barber.bio)),
    h('div', null,
      h('h2', null, 'Recent work'),
      photos.length
        ? h('div', { class: 'work' }, photos.map((p) => h('figure', null, h('img', { src: p.src, alt: p.caption || `Work by ${barber.display_name}`, loading: 'lazy' }), p.caption && h('figcaption', null, p.caption))))
        : h('div', { class: 'empty' }, `${first} has not added photos yet.`)));

  const lines = hoursLines(hours);
  const side = h('aside', { class: 'profile-side' },
    barber.is_walkin_chair
      ? h('div', { class: 'empty' }, `${first}'s chair is for walk-ins and cannot be booked online. Just come in.`)
      : h('a', { class: 'btn btn-block', href: `/book?barber=${barber.id}` }, `Book ${first}`),
    h('div', null,
      h('h2', null, 'Hours'),
      h('div', { class: 'hours-list' }, lines.map((l) => h('div', { class: 'row' }, h('span', null, l.days), h('span', null, l.text))))),
    barber.public_phone && h('a', { class: 'btn btn-ghost btn-block', href: `tel:${barber.public_phone}` }, icon('phone', 18), `Prefer to call ${first}?`));

  fill(root, h('div', { class: 'wrap page' },
    h('a', { class: 'crumb', href: '/#barbers' }, icon('back', 16), 'All barbers'),
    h('div', { class: 'profile-top' },
      h('div', { class: 'avatar' }, barber.initials),
      h('div', null, h('h1', null, barber.display_name), h('p', { class: 'muted' }, barber.specialty))),
    h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('small', null, 'Average cut'), h('b', null, `${barber.avg_cut_min} min`)),
      !barber.is_walkin_chair && h('div', { class: 'stat' }, h('small', null, 'Next free today'), h('b', null, listed?.next_free_today || 'None left'))),
    h('div', { class: 'profile-cols' }, main, side)));
}
