import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { orderWaiting } from '../src/services/queue.js';

const b = (id, start_min, duration_min = 30) => ({ kind: 'booking', id, start_min, key_min: start_min, duration_min });
const w = (id, key_min) => ({ kind: 'walkin', id, key_min });
const order = (entries, from, avg = 30) => orderWaiting(entries, from, avg).map((e) => `${e.kind[0]}${e.id}`).join(' ');

describe('calling order: booked customers keep their time', () => {
  it('a walk-in goes first when their cut ends before the booking starts', () => assert.equal(order([b(1, 600), w(1, 540)], 570), 'w1 b1'));
  it('a walk-in who would run into a booking waits, even if they came first', () => assert.equal(order([b(1, 600), w(1, 540)], 580), 'b1 w1'));
  it('walk-ins keep their own order and fill the gaps', () => assert.equal(order([b(1, 600), b(2, 690), w(2, 545), w(1, 540), w(3, 550)], 570), 'w1 b1 w2 w3 b2'));
  it('back-to-back bookings are not split', () => assert.equal(order([b(2, 630), b(1, 600), w(1, 500)], 600), 'b1 b2 w1'));
  it('a late booking still goes before walk-ins', () => assert.equal(order([b(1, 600), w(1, 590)], 615), 'b1 w1'));
  it('handles only one kind, or nobody', () => { assert.equal(order([w(2, 5), w(1, 5)], 0), 'w1 w2'); assert.equal(order([], 0), ''); });
});
