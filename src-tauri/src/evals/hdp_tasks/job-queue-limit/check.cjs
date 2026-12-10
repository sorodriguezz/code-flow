const assert = require('node:assert/strict');
const run = require('./_harness.cjs');
const load = () => require('../src/jobs.cjs').createJobs;
const tick = () => new Promise((resolve) => setImmediate(resolve));
function gated() {
  const state = { started: [], running: 0, max: 0, open: [] };
  state.processJob = (job) => new Promise((resolve) => {
    state.started.push(job); state.running += 1; state.max = Math.max(state.max, state.running);
    state.open.push(() => { state.running -= 1; resolve(`done-${job}`); });
  });
  state.drain = async () => {
    for (let i = 0; i < 60; i += 1) { await tick(); const batch = state.open.splice(0); if (!batch.length && i > 3) return; batch.forEach((release) => release()); }
  };
  return state;
}
const settle = (p) => p.then((value) => ({ value }), (error) => ({ error }));
run({
  'results-in-order': async () => {
    const state = gated(); const jobs = load()(state.processJob);
    const all = [1, 2, 3, 4].map((n) => jobs.submit(n));
    await state.drain();
    assert.deepEqual(await Promise.all(all), ['done-1', 'done-2', 'done-3', 'done-4']);
    assert.deepEqual(state.started, [1, 2, 3, 4]);
  },
  'at-most-two-concurrent': async () => {
    const state = gated(); const jobs = load()(state.processJob);
    const all = [1, 2, 3, 4, 5, 6, 7].map((n) => jobs.submit(n));
    await state.drain(); await Promise.all(all);
    assert.equal(state.max, 2);
  },
  'rejects-beyond-five-waiting': async () => {
    const state = gated(); const jobs = load()(state.processJob);
    const accepted = [1, 2, 3, 4, 5, 6, 7].map((n) => jobs.submit(n));
    await tick();
    const extra = settle(jobs.submit(8));
    const outcome = await Promise.race([extra, tick().then(() => null)]);
    assert.ok(outcome && outcome.error && outcome.error.code === 'QUEUE_FULL');
    await state.drain(); await Promise.all(accepted);
    assert.deepEqual(state.started, [1, 2, 3, 4, 5, 6, 7]);
  },
  'slot-frees-as-jobs-start': async () => {
    const state = gated(); const jobs = load()(state.processJob);
    const accepted = [1, 2, 3, 4, 5, 6, 7].map((n) => jobs.submit(n));
    await tick();
    state.open.shift()();
    await tick();
    const late = jobs.submit(9);
    await state.drain();
    assert.equal(await late, 'done-9');
    await Promise.all(accepted);
  },
  'close-drains-accepted': async () => {
    const state = gated(); const jobs = load()(state.processJob);
    const all = [1, 2, 3, 4].map((n) => jobs.submit(n));
    let closed = false;
    const closing = jobs.close().then(() => { closed = true; });
    await tick();
    assert.equal(closed, false);
    const late = await settle(jobs.submit(5));
    assert.equal(late.error && late.error.code, 'CLOSED');
    await state.drain(); await closing;
    assert.equal(closed, true);
    assert.equal((await Promise.all(all)).length, 4);
    assert.ok(!state.started.includes(5));
  },
  'accepts-again-after-drain': async () => {
    const state = gated(); const jobs = load()(state.processJob);
    const first = [1, 2, 3, 4, 5, 6, 7].map((n) => jobs.submit(n));
    await state.drain(); await Promise.all(first);
    const again = [10, 11, 12].map((n) => jobs.submit(n));
    await state.drain();
    assert.deepEqual(await Promise.all(again), ['done-10', 'done-11', 'done-12']);
  },
});
