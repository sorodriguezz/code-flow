const assert = require('node:assert/strict');
const run = require('./_harness.cjs');
const load = () => require('../src/stats.cjs');
run({
  'odd-count': async () => {
    assert.equal(load().median([10, 9, 100]), 10);
    assert.equal(load().median([-5, 3, -20, 7, 0]), 0);
    assert.equal(load().median([7]), 7);
  },
  'even-count': async () => {
    assert.equal(load().median([1, 2, 3, 4]), 2.5);
    assert.equal(load().median([100, 2, 30, 4]), 17);
  },
  'empty-is-null': async () => assert.equal(load().median([]), null),
  'input-untouched': async () => {
    const input = [3, 1, 2];
    load().median(input);
    assert.deepEqual(input, [3, 1, 2]);
  },
  'api-unchanged': async () => assert.deepEqual(Object.keys(load()), ['median']),
});
