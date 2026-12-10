const assert = require('node:assert/strict');
const run = require('./_harness.cjs');
const load = () => require('../src/batches.cjs').processInBatches;
const ticks = async (n) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
run({
  'results-in-input-order': async () => {
    const processInBatches = load();
    const out = await processInBatches([1, 2, 3, 4, 5], 3, async (n) => { await ticks(6 - n); return n * 10; });
    assert.deepEqual(out, [10, 20, 30, 40, 50]);
  },
  'batches-run-sequentially': async () => {
    const processInBatches = load(); const log = [];
    await processInBatches([1, 2, 3, 4], 2, async (n) => { log.push(`start${n}`); await ticks(n === 1 ? 5 : 1); log.push(`end${n}`); });
    assert.ok(log.indexOf('start3') > log.indexOf('end1') && log.indexOf('start3') > log.indexOf('end2'), log.join());
    assert.ok(log.indexOf('start4') > log.indexOf('end1'));
  },
  'batch-items-run-concurrently': async () => {
    const processInBatches = load(); const log = [];
    await processInBatches([1, 2, 3], 3, async (n) => { log.push(`start${n}`); await ticks(2); log.push(`end${n}`); });
    assert.deepEqual(log.slice(0, 3), ['start1', 'start2', 'start3']);
  },
  'error-stops-later-batches': async () => {
    const processInBatches = load(); const started = []; const boom = new Error('boom');
    const error = await processInBatches([1, 2, 3, 4], 2, async (n) => { started.push(n); await ticks(1); if (n === 2) throw boom; return n; }).then(() => null, (e) => e);
    assert.equal(error, boom);
    await ticks(10);
    assert.deepEqual(started, [1, 2]);
  },
  'index-and-empty': async () => {
    const processInBatches = load(); const seen = [];
    assert.deepEqual(await processInBatches([], 3, async () => { seen.push('called'); }), []);
    assert.deepEqual(seen, []);
    const out = await processInBatches(['a', 'b', 'c'], 2, async (item, index) => `${item}${index}`);
    assert.deepEqual(out, ['a0', 'b1', 'c2']);
  },
});
