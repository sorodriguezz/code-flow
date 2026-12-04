// Acceptance oracle for SCH-001. Protected: changing it needs the requirement owner's approval.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { overlaps } from '../../src/domain/interval.ts';

describe('SCH-001 overlapping reservations', () => {
  it('AC-001 rejects overlapping reservations', () => {
    assert.equal(overlaps({ start: 10, end: 20 }, { start: 15, end: 25 }), true);
    assert.equal(overlaps({ start: 10, end: 20 }, { start: 12, end: 18 }), true);
  });

  it('AC-001 is symmetric', () => {
    const a = { start: 10, end: 20 };
    const b = { start: 15, end: 25 };
    assert.equal(overlaps(a, b), overlaps(b, a));
  });

  it('AC-002 allows adjacent half-open intervals', () => {
    assert.equal(overlaps({ start: 10, end: 20 }, { start: 20, end: 30 }), false);
    assert.equal(overlaps({ start: 20, end: 30 }, { start: 10, end: 20 }), false);
  });

  it('rejects invalid intervals', () => {
    assert.throws(() => overlaps({ start: 20, end: 10 }, { start: 0, end: 5 }), /invalid interval/);
    assert.throws(() => overlaps({ start: 0, end: 5 }, { start: 7, end: 7 }), /invalid interval/);
  });
});
