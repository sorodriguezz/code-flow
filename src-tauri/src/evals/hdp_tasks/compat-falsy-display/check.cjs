const assert = require('node:assert/strict');
const run = require('./_harness.cjs');
const load = () => require('../src/format.cjs');
run({
  'keeps-zero': async () => assert.equal(load().forDisplay(0), '0'),
  'keeps-false-and-empty': async () => { assert.equal(load().forDisplay(false), 'false'); assert.equal(load().forDisplay(''), ''); },
  'missing-still-missing': async () => { assert.equal(load().forDisplay(null), 'missing'); assert.equal(load().forDisplay(undefined), 'missing'); },
  'api-unchanged': async () => assert.deepEqual(Object.keys(load()), ['forDisplay']),
});
