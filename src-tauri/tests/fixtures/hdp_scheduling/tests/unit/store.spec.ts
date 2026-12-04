import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ReservationStore } from '../../src/infra/store.ts';

it('keeps only reservations that do not overlap', () => {
  const store = new ReservationStore();
  assert.equal(store.add({ start: 10, end: 20 }), true);
  assert.equal(store.add({ start: 15, end: 25 }), false);
  assert.equal(store.add({ start: 20, end: 30 }), true);
  assert.equal(store.size, 2);
});
