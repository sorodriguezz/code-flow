const assert = require('node:assert/strict');
const run = require('./_harness.cjs');
const tick = () => new Promise((resolve) => setImmediate(resolve));
function world() {
  const { LeaseLock } = require('../src/lock.cjs');
  const { MemoryStore } = require('../src/store.cjs');
  const { saveReport } = require('../src/report.cjs');
  const clock = { time: 1000, now: () => clock.time };
  return { clock, lock: new LeaseLock(clock, 100), store: new MemoryStore(), saveReport };
}
run({
  'saves-normally': async () => {
    const { clock, lock, store, saveReport } = world();
    assert.equal(await saveReport(lock, store, clock, 'r1', async () => 'A'), true);
    assert.equal(store.get('r1'), 'A');
  },
  'expired-before-write-never-overwrites': async () => {
    const { clock, lock, store, saveReport } = world();
    const result = await saveReport(lock, store, clock, 'r1', async () => {
      clock.time += 500;
      const newer = await lock.acquire('report:r1');
      await store.put('r1', 'B', newer.token);
      return 'A';
    });
    assert.equal(result, false);
    assert.equal(store.get('r1'), 'B');
  },
  'expiry-during-write-never-overwrites': async () => {
    const { clock, lock, store, saveReport } = world();
    let release; const gate = new Promise((resolve) => { release = resolve; });
    let first = true;
    store.delay = () => { if (first) { first = false; return gate; } return undefined; };
    const pending = saveReport(lock, store, clock, 'r1', async () => 'A');
    await tick();
    clock.time += 500;
    const newer = await lock.acquire('report:r1');
    await store.put('r1', 'B', newer.token);
    release();
    assert.equal(await pending, false);
    assert.equal(store.get('r1'), 'B');
  },
  'successive-saves-work': async () => {
    const { clock, lock, store, saveReport } = world();
    assert.equal(await saveReport(lock, store, clock, 'r1', async () => 'A'), true);
    clock.time += 500;
    assert.equal(await saveReport(lock, store, clock, 'r1', async () => 'B'), true);
    assert.equal(store.get('r1'), 'B');
  },
  'compute-error-propagates': async () => {
    const { clock, lock, store, saveReport } = world();
    await assert.rejects(saveReport(lock, store, clock, 'r1', async () => { throw new Error('compute failed'); }), /compute failed/);
    assert.equal(store.get('r1'), undefined);
  },
});
