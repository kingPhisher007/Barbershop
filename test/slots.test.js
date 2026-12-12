import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fmtTime, getSlots, nextFree, serviceDuration } from '../src/services/slots.js';

// 2030-01-07 is a Monday (weekday 1); 2030-01-13 is a Sunday (0).
const MON = '2030-01-07';
const TUE = '2030-01-08';
const SUN = '2030-01-13';
const week = [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_min: 540, end_min: 1080 }));
const kojo = { avg_cut_min: 35, buffer_min: 5 };
const early = new Date('2030-01-01T00:00:00Z'); // "now" well before the test dates

const slots = (over = {}) => getSlots({ barber: kojo, durationMin: 35, date: TUE, hours: week, now: early, ...over });

describe('fmtTime', () => {
  it('formats 12-hour labels', () => {
    assert.equal(fmtTime(0), '12:00 AM');
    assert.equal(fmtTime(555), '9:15 AM');
    assert.equal(fmtTime(615), '10:15 AM');
    assert.equal(fmtTime(720), '12:00 PM');
    assert.equal(fmtTime(725), '12:05 PM');
    assert.equal(fmtTime(780), '1:00 PM');
    assert.equal(fmtTime(1439), '11:59 PM');
  });
});

describe('serviceDuration', () => {
  it('avg, avg_plus, fixed', () => {
    assert.equal(serviceDuration({ kind: 'avg', minutes: 0 }, kojo), 35);
    assert.equal(serviceDuration({ kind: 'avg_plus', minutes: 15 }, kojo), 50);
    assert.equal(serviceDuration({ kind: 'fixed', minutes: 20 }, kojo), 20);
    assert.throws(() => serviceDuration({ kind: 'x', minutes: 1 }, kojo), TypeError);
  });
});

describe('getSlots grid', () => {
  it('steps by the barber average cut and starts at opening', () => {
    const s = slots();
    assert.equal(s[0].start_min, 540);
    assert.equal(s[1].start_min, 575);
    assert.equal(s[2].start_min, 610);
    for (let i = 1; i < s.length; i++) assert.equal(s[i].start_min - s[i - 1].start_min, 35);
    assert.equal(s[0].label, '9:00 AM');
    assert.equal(s[1].label, '9:35 AM');
    assert.equal(s[0].end_min, 575);
  });

  it('keeps the whole duration plus buffer inside working hours', () => {
    const s = slots();
    const last = s.at(-1);
    assert.ok(last.start_min + 35 + 5 <= 1080);
    assert.ok(last.start_min + 35 + 35 + 5 > 1080, 'one more step would not fit');
    assert.equal(s.length, 15);
  });

  it('longer services shrink the tail of the day but not the step', () => {
    const s = slots({ durationMin: 50 }); // haircut + beard
    assert.equal(s[1].start_min - s[0].start_min, 35);
    assert.ok(s.at(-1).start_min + 50 + 5 <= 1080);
    assert.equal(s[0].end_min, 590);
  });

  it('a different barber step changes the grid', () => {
    const s = slots({ barber: { avg_cut_min: 30, buffer_min: 5 }, durationMin: 30 });
    assert.equal(s[1].start_min - s[0].start_min, 30);
  });

  it('buffer defaults to 5 and a zero buffer fits one more slot', () => {
    const a = slots({ barber: { avg_cut_min: 30 }, durationMin: 30 });
    const b = slots({ barber: { avg_cut_min: 30, buffer_min: 0 }, durationMin: 30 });
    assert.equal(a.length, 17); // 540..1040: last start s where s+35<=1080 -> s<=1045 -> 16 steps +1
    assert.equal(b.length, 18);
  });

  it('supports several windows per day (lunch break)', () => {
    const hours = [
      { weekday: 2, start_min: 540, end_min: 720 },
      { weekday: 2, start_min: 840, end_min: 1020 },
    ];
    const s = slots({ hours });
    assert.ok(s.some((x) => x.start_min === 540));
    assert.ok(s.some((x) => x.start_min === 840));
    assert.ok(!s.some((x) => x.start_min > 720 - 40 && x.start_min < 840));
  });

  it('all slots are available on an empty future day', () => {
    assert.ok(slots().every((x) => x.available));
  });
});

describe('getSlots closed days and time off', () => {
  it('returns [] on a day with no hours (Sunday)', () => {
    assert.deepEqual(slots({ date: SUN }), []);
  });
  it('returns [] when the barber has time off (string or object form)', () => {
    assert.deepEqual(slots({ timeOff: [TUE] }), []);
    assert.deepEqual(slots({ timeOff: [{ date: TUE, reason: 'family' }] }), []);
  });
  it('time off on another day does not matter', () => {
    assert.equal(slots({ timeOff: [MON] }).length, 15);
  });
  it('empty hours list means closed', () => {
    assert.deepEqual(slots({ hours: [] }), []);
  });
});

describe('getSlots overlap with bookings', () => {
  const avail = (s) => s.filter((x) => x.available).map((x) => x.start_min);

  it('flags the booked slot and the slot its buffer touches, but keeps them listed', () => {
    const s = slots({ bookings: [{ start_min: 540, duration_min: 35 }] });
    assert.equal(s[0].available, false); // 9:00 booked
    assert.equal(s[1].available, false); // 9:35 starts inside 9:00-9:40 (35 + 5 buffer)
    assert.equal(s[2].available, true); // 10:10 free
    assert.equal(s.length, 15);
  });

  it('a booking ending exactly where the next slot starts leaves it free', () => {
    // booked 9:00 for 30 min with buffer 5 -> occupies until 9:35, slot 9:35 free
    const s = slots({ bookings: [{ start_min: 540, duration_min: 30 }] });
    assert.equal(s[1].available, true);
  });

  it('a long booking blocks several slots', () => {
    const s = slots({ bookings: [{ start_min: 575, duration_min: 90 }] }); // 9:35..11:10
    assert.equal(avail(s)[0], 680);
    assert.equal(s.find((x) => x.start_min === 540).available, false, '9:00+40 overlaps 9:35 start');
    assert.equal(s.find((x) => x.start_min === 575).available, false);
    assert.equal(s.find((x) => x.start_min === 610).available, false);
    assert.equal(s.find((x) => x.start_min === 645).available, false);
    assert.equal(s.find((x) => x.start_min === 680).available, true);
  });

  it('a longer requested service is blocked by a booking later in its span', () => {
    const s = slots({ durationMin: 50, bookings: [{ start_min: 610, duration_min: 35 }] });
    // 9:35 + 50 + 5 = 10:30 overlaps booking at 10:10
    assert.equal(s.find((x) => x.start_min === 575).available, false);
    assert.equal(s.find((x) => x.start_min === 540).available, true, '9:00 + 50 + 5 buffer ends 9:55, before 10:10');
  });

  it('bookings on other times do not affect free slots', () => {
    const s = slots({ bookings: [{ start_min: 960, duration_min: 35 }] });
    assert.equal(s[0].available, true);
  });
});

describe('getSlots today cutoff', () => {
  const at = (hhmm) => new Date(`${MON}T${hhmm}:00Z`);
  it('requires start >= now + 10 minutes', () => {
    const s = slots({ date: MON, now: at('09:35') }); // cutoff 9:45
    assert.equal(s.find((x) => x.start_min === 540).available, false);
    assert.equal(s.find((x) => x.start_min === 575).available, false);
    assert.equal(s.find((x) => x.start_min === 610).available, true); // 10:10
  });
  it('exactly 10 minutes ahead is allowed, 9 is not', () => {
    assert.equal(slots({ date: MON, now: at('09:25') }).find((x) => x.start_min === 575).available, true);
    assert.equal(slots({ date: MON, now: at('09:26') }).find((x) => x.start_min === 575).available, false);
  });
  it('after closing everything is unavailable but still listed', () => {
    const s = slots({ date: MON, now: at('19:00') });
    assert.equal(s.length, 15);
    assert.ok(s.every((x) => !x.available));
  });
  it('past dates are fully unavailable; future dates ignore the clock', () => {
    assert.ok(slots({ date: MON, now: new Date('2030-01-09T08:00:00Z') }).every((x) => !x.available));
    assert.ok(slots({ date: TUE, now: at('23:00') }).every((x) => x.available));
  });
});

describe('nextFree', () => {
  it('returns the first available slot, honoring fromMin', () => {
    const s = slots({ bookings: [{ start_min: 540, duration_min: 35 }] });
    assert.equal(nextFree(s).start_min, 610);
    assert.equal(nextFree(s, 700).start_min, 715);
  });
  it('returns null when nothing is free', () => {
    assert.equal(nextFree([]), null);
    assert.equal(nextFree(slots({ date: SUN })), null);
  });
});

describe('getSlots input validation', () => {
  it('rejects bad input', () => {
    assert.throws(() => slots({ date: 'nope' }), TypeError);
    assert.throws(() => slots({ durationMin: 0 }), TypeError);
    assert.throws(() => slots({ barber: {} }), TypeError);
  });
});
