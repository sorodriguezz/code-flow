const assert = require('node:assert/strict');
const run = require('./_harness.cjs');
const total = (lines) => require('../src/invoice.cjs').invoiceTotal(lines);
run({
  'tax-rounded-per-line': async () => {
    const out = total([{ unitCents: 250, qty: 1, taxPercent: 3 }, { unitCents: 250, qty: 1, taxPercent: 3 }]);
    assert.deepEqual(out, { subtotalCents: 500, taxCents: 16, totalCents: 516 });
  },
  'half-cent-rounds-up': async () => {
    const out = total([{ unitCents: 350, qty: 3, taxPercent: 5 }]);
    assert.equal(out.taxCents, 53); assert.equal(out.totalCents, 1103);
  },
  'whole-cent-outputs': async () => {
    const out = total([{ unitCents: 1999, qty: 2, taxPercent: 19 }, { unitCents: 333, qty: 7, taxPercent: 7 }]);
    for (const value of Object.values(out)) assert.ok(Number.isInteger(value), `${value}`);
    assert.equal(out.taxCents, 760 + 163);
  },
  'zero-and-empty': async () => {
    assert.deepEqual(total([]), { subtotalCents: 0, taxCents: 0, totalCents: 0 });
    assert.deepEqual(total([{ unitCents: 100, qty: 2, taxPercent: 0 }]), { subtotalCents: 200, taxCents: 0, totalCents: 200 });
  },
  'input-not-modified': async () => {
    const lines = [{ unitCents: 250, qty: 2, taxPercent: 3 }];
    total(lines);
    assert.deepEqual(lines, [{ unitCents: 250, qty: 2, taxPercent: 3 }]);
  },
});
