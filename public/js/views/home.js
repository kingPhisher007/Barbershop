import { api } from '../api.js';
import { fill, h, icon } from '../dom.js';
import { parseTimeLabel } from '../format.js';

const HOW = [
  ['Pick your barber', 'Every barber has their own profile and work. Choose the one you trust.'],
  ['Choose a time', 'Times match your barber\'s usual cut length, so nobody runs late.'],
  ['Barber confirms', 'You get a message as soon as your barber says yes.'],
  ['Walk in when you\'re next', 'We tell you when it is nearly your turn. No sitting around.'],
];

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

  // The barber with the earliest free time today, for the hero card.
  const soonest = bookable
    .filter((b) => b.next_free_today)
    .sort((a, b) => parseTimeLabel(a.next_free_today) - parseTimeLabel(b.next_free_today))[0];
  const heroBarber = soonest || bookable[0];
  const first = (name) => name.split(' ')[0];

  const hero = h('section', { class: 'wrap hero' },
    h('div', { class: 'hero-copy' },
      h('div', { class: 'eyebrow' }, 'Book ahead. Skip the queue.'),
      h('h1', null, 'Skip the queue.', h('span', null, 'Keep the cut.')),
      h('p', { class: 'hero-lede' }, 'Choose the barber you trust, pick a time that works, and we\'ll tell you the moment you\'re next. No more sitting in the shop waiting for your turn.'),
      h('div', { class: 'hero-actions' },
        h('a', { class: 'btn', href: '/book' }, 'Book a barber'),
        h('a', { class: 'btn btn-ghost', href: '/#how' }, 'How it works')),
      h('div', { class: 'hero-steps' },
        h('div', null, h('b', null, '01'), 'Pick your barber'),
        h('div', null, h('b', null, '02'), 'Choose a time'),
        h('div', null, h('b', null, '03'), 'Walk in when you\'re next'))),
    h('div', { class: 'hero-visual' },
      heroBarber && h('div', { class: 'hero-initials', 'aria-hidden': 'true' }, heroBarber.initials),
      heroBarber?.next_free_today && h('div', { class: 'next-free' },
        h('small', null, `Next free: ${first(heroBarber.display_name)}`),
        h('strong', null, heroBarber.next_free_today)),
      h('div', { class: 'alert-card' },
        h('div', { class: 'bell' }, icon('bell')),
        h('div', null,
          h('div', { class: 'row' }, h('span', null, shop.name), h('span', null, 'Now')),
          h('p', null, `You're next. ${heroBarber ? first(heroBarber.display_name) : 'Your barber'} is finishing up, head over now.`)))));

  const strip = h('div', { class: 'strip', 'aria-hidden': 'true' },
    h('div', { class: 'wrap' },
      ['Book ahead', 'Pick your barber', 'Walk in on time', 'Pay after your cut'].flatMap((t, i, a) => (i < a.length - 1 ? [h('span', null, t), h('span', { class: 'sep' }, '/')] : [h('span', null, t)]))));

  const barberCards = bookable.map((b) => h('article', { class: 'barber-card' },
    h('div', { class: 'portrait' },
      h('span', { class: 'initials' }, b.initials),
      rec.barber_id === b.id && h('span', { class: 'badge' }, 'Your usual')),
    h('div', { class: 'card-body' },
      h('h3', null, b.display_name),
      h('p', { class: 'muted' }, b.specialty),
      h('div', { class: 'card-meta' },
        h('span', null, `Average cut ${b.avg_cut_min} min`),
        h('span', null, b.next_free_today ? `Next free today ${b.next_free_today}` : 'Fully booked today'))),
    h('div', { class: 'card-actions' },
      h('a', { class: 'btn', href: `/book?barber=${b.id}` }, `Book ${first(b.display_name)}`),
      h('a', { class: 'btn btn-ghost', href: `/barber/${b.id}` }, 'Profile'))));

  const barbersSection = h('section', { class: 'wrap section', id: 'barbers' },
    h('div', { class: 'section-head' },
      h('div', null, h('div', { class: 'kicker' }, 'The barbers'), h('h2', null, 'Choose your barber')),
      h('p', null, 'Every barber runs their own profile, hours and portfolio. Pick the one whose work you like.')),
    barberCards.length ? h('div', { class: 'grid-cards' }, barberCards) : h('div', { class: 'empty' }, 'No barbers are taking bookings right now. Check back soon.'),
    walkin && h('div', { class: 'note-box' },
      icon('scissors', 26),
      h('div', null, h('b', null, 'Walk-ins welcome. '), `${walkin.display_name}'s chair is always kept free for people without a booking.`)));

  const howSection = h('section', { class: 'wrap section', id: 'how' },
    h('div', { class: 'section-head' },
      h('div', null, h('div', { class: 'kicker' }, 'How it works'), h('h2', null, 'Four steps. No waiting room.'))),
    h('div', { class: 'steps' },
      HOW.map(([title, text], i) => h('div', { class: 'step' }, h('b', null, `0${i + 1}`), h('h3', null, title), h('p', null, text)))));

  const servicesSection = h('section', { class: 'wrap section', id: 'services' },
    h('div', { class: 'services' },
      h('div', { class: 'services-intro' },
        h('div', { class: 'kicker' }, 'Services'),
        h('h2', null, 'Pay after the cut'),
        h('p', null, 'No deposits and no card on file. Book, get your cut, then pay your barber at the shop.')),
      h('div', { class: 'price-list' },
        services.map((s) => h('div', { class: 'price-row' },
          h('div', null, h('h3', null, s.name), h('p', null, serviceNote(s))),
          h('div', { class: 'price' }, s.price_label))))));

  fill(root, hero, strip, barbersSection, howSection, servicesSection);
}
