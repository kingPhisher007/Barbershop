import { api } from '../api.js';
import { fill, h, icon } from '../dom.js';

function serviceNote(s) {
  if (s.kind === 'avg') return 'About your barber\'s usual cut time';
  if (s.kind === 'avg_plus') return `${s.extra_min} min longer than a usual cut`;
  return `About ${s.duration_min} min`;
}

export async function homeView(root, { shop, setTitle }) {
  setTitle();
  const [{ barbers }, { services }, rec] = await Promise.all([
    api.barbers(),
    api.services(),
    api.recommendation().catch(() => ({ barber_id: null })),
  ]);
  const bookable = barbers.filter((b) => !b.is_walkin_chair);
  const walkin = barbers.find((b) => b.is_walkin_chair);

  const first = (name) => name.split(' ')[0];

  const intro = h('section', { class: 'wrap shop-intro' },
    h('h1', null, shop.name),
    (shop.address || shop.phone) && h('p', { class: 'shop-facts' },
      shop.address && h('span', null, shop.address),
      shop.phone && h('a', { href: `tel:${shop.phone}` }, shop.phone)),
    bookable.length > 0 && h('a', { class: 'btn', href: '/book' }, 'Book a cut'));

  const barberCards = bookable.map((b) => h('article', { class: 'barber-card' },
    h('div', { class: 'portrait' },
      h('span', { class: 'initials' }, b.initials),
      rec.barber_id === b.id && h('span', { class: 'badge' }, 'Your usual')),
    h('div', { class: 'card-body' },
      h('h3', null, b.display_name),
      h('p', { class: 'muted' }, b.specialty),
      h('div', { class: 'card-meta' },
        h('span', null, `Average cut ${b.avg_cut_min} min`),
        h('span', null, b.next_free_today ? `Next free today ${b.next_free_today}` : 'No free time today'))),
    h('div', { class: 'card-actions' },
      h('a', { class: 'btn', href: `/book?barber=${b.id}` }, `Book ${first(b.display_name)}`),
      h('a', { class: 'btn btn-ghost', href: `/barber/${b.id}` }, 'Profile'))));

  const barbersSection = h('section', { class: 'wrap section', id: 'barbers' },
    h('div', { class: 'section-head' }, h('h2', null, 'Barbers')),
    barberCards.length ? h('div', { class: 'grid-cards' }, barberCards) : h('div', { class: 'empty' }, 'No barbers are taking bookings right now. Check back soon.'),
    walkin && h('div', { class: 'note-box' },
      icon('scissors', 26),
      h('div', null, h('b', null, 'Walk-ins welcome. '), `${walkin.display_name}'s chair is kept for people without a booking.`)));

  const servicesSection = services.length > 0 && h('section', { class: 'wrap section', id: 'services' },
    h('div', { class: 'section-head' }, h('h2', null, 'Services and prices')),
    h('div', { class: 'price-list' },
      services.map((s) => h('div', { class: 'price-row' },
        h('div', null, h('h3', null, s.name), h('p', null, serviceNote(s))),
        h('div', { class: 'price' }, s.price_label)))));

  fill(root, intro, barbersSection, servicesSection);
}
