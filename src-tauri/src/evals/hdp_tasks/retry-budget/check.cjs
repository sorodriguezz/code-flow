const assert = require('node:assert/strict');
const run = require('./_harness.cjs');
const load = () => require('../src/retry.cjs').retry;
const transient = () => Object.assign(new Error('unavailable'), { status: 503 });
function clockOf() {
  const clock = { time: 0, sleeps: [], now: () => clock.time, sleep: async (ms) => { clock.sleeps.push(ms); clock.time += ms; } };
  return clock;
}
run({
  'succeeds-on-third-call': async () => {
    const retry = load(); const clock = clockOf(); let calls = 0;
    const result = await retry(async () => { calls += 1; if (calls === 3) return 'ok'; throw transient(); }, clock, 50);
    assert.equal(result, 'ok'); assert.equal(calls, 3); assert.deepEqual(clock.sleeps, [2, 4]);
  },
  'permanent-error-single-call': async () => {
    const retry = load(); const clock = clockOf(); let calls = 0;
    await assert.rejects(retry(async () => { calls += 1; throw Object.assign(new Error('permanent'), { status: 400 }); }, clock, 50));
    assert.equal(calls, 1); assert.deepEqual(clock.sleeps, []);
  },
  'at-most-three-calls': async () => {
    const retry = load(); const clock = clockOf(); let calls = 0;
    await assert.rejects(retry(async () => { calls += 1; throw transient(); }, clock, 1000));
    assert.equal(calls, 3);
  },
  'deadline-respected': async () => {
    const retry = load(); const clock = clockOf();
    await assert.rejects(retry(async () => { clock.time += 3; throw transient(); }, clock, 4));
    assert.ok(clock.time <= 4, `elapsed ${clock.time}`);
  },
  'no-attempt-starts-past-deadline': async () => {
    const retry = load(); const clock = clockOf(); const starts = [];
    await assert.rejects(retry(async () => { starts.push(clock.time); clock.time += 1; throw transient(); }, clock, 5));
    assert.ok(starts.every((at) => at < 5), `starts ${starts}`);
  },
  'keeps-last-failure': async () => {
    const retry = load(); const clock = clockOf(); let n = 0;
    const error = await retry(async () => { n += 1; clock.time += 3; throw Object.assign(new Error(`unavailable-${n}`), { status: 503 }); }, clock, 4).then(() => null, (e) => e);
    assert.ok(error); assert.equal(error.status, 503); assert.match(error.message, /^unavailable-\d$/);
  },
});
