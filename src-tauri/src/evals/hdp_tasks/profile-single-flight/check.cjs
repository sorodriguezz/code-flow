const assert = require('node:assert/strict');
const run = require('./_harness.cjs');
const load = () => require('../src/profiles.cjs').createProfileCache;
const tick = () => new Promise((resolve) => setImmediate(resolve));
function upstream() {
  const calls = [];
  const fetchProfile = (id) => new Promise((resolve, reject) => calls.push({ id, resolve, reject }));
  return { calls, fetchProfile };
}
run({
  'concurrent-same-id-one-fetch': async () => {
    const { calls, fetchProfile } = upstream(); const cache = load()(fetchProfile);
    const all = [cache.get('a'), cache.get('a'), cache.get('a')];
    await tick();
    assert.equal(calls.length, 1);
    calls[0].resolve({ id: 'a', name: 'Ada' });
    for (const profile of await Promise.all(all)) assert.deepEqual(profile, { id: 'a', name: 'Ada' });
  },
  'different-ids-independent': async () => {
    const { calls, fetchProfile } = upstream(); const cache = load()(fetchProfile);
    const a = cache.get('a'); const b = cache.get('b');
    await tick();
    assert.equal(calls.length, 2);
    calls.find((call) => call.id === 'b').resolve('B');
    assert.equal(await b, 'B');
    calls.find((call) => call.id === 'a').resolve('A');
    assert.equal(await a, 'A');
  },
  'cached-after-success': async () => {
    const { calls, fetchProfile } = upstream(); const cache = load()(fetchProfile);
    const first = cache.get('a'); await tick(); calls[0].resolve('A'); await first;
    assert.equal(await cache.get('a'), 'A');
    assert.equal(calls.length, 1);
  },
  'failure-not-remembered': async () => {
    const { calls, fetchProfile } = upstream(); const cache = load()(fetchProfile);
    const first = cache.get('a'); await tick();
    calls[0].reject(new Error('boom'));
    await assert.rejects(first, /boom/);
    const retry = cache.get('a'); await tick();
    assert.equal(calls.length, 2);
    calls[1].resolve('A');
    assert.equal(await retry, 'A');
  },
  'waiters-share-failure': async () => {
    const { calls, fetchProfile } = upstream(); const cache = load()(fetchProfile);
    const waiters = [cache.get('a'), cache.get('a')].map((p) => p.then(() => 'ok', (e) => e.message));
    await tick();
    assert.equal(calls.length, 1);
    calls[0].reject(new Error('boom'));
    assert.deepEqual(await Promise.all(waiters), ['boom', 'boom']);
  },
});
