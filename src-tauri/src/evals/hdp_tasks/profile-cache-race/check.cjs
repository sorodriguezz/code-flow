const assert = require('node:assert/strict');
const http = require('node:http');
const run = require('./_harness.cjs');
const load = () => require('../src/server.cjs').createHandler;
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function withServer(loadProfile, fn) {
  const server = http.createServer(load()(loadProfile));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (p) => fetch(base + p, { headers: { connection: 'close' } });
  try { return await fn(get); } finally { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
}
function loader({ delay = 20, fail = () => false } = {}) {
  const state = { calls: [], inflight: 0, maxInflight: 0 };
  state.fn = async (id) => {
    state.calls.push(id);
    state.inflight += 1; state.maxInflight = Math.max(state.maxInflight, state.inflight);
    await tick(delay);
    state.inflight -= 1;
    if (fail(state.calls.length)) throw new Error('load failed');
    return { id, name: `user-${id}` };
  };
  return state;
}

run({
  'serves-profile': async () => {
    const l = loader();
    await withServer(l.fn, async (get) => {
      const ok = await get('/profile/42');
      assert.equal(ok.status, 200);
      assert.deepEqual(await ok.json(), { id: '42', name: 'user-42' });
      assert.equal((await get('/other')).status, 404);
    });
  },
  'sequential-requests-load-once': async () => {
    const l = loader();
    await withServer(l.fn, async (get) => {
      assert.equal((await get('/profile/a')).status, 200);
      assert.equal((await get('/profile/a')).status, 200);
      assert.equal(l.calls.length, 1);
    });
  },
  'concurrent-requests-load-once': async () => {
    const l = loader({ delay: 60 });
    await withServer(l.fn, async (get) => {
      const responses = await Promise.all(Array.from({ length: 10 }, () => get('/profile/a')));
      assert.ok(responses.every((r) => r.status === 200));
      const bodies = await Promise.all(responses.map((r) => r.json()));
      assert.ok(bodies.every((b) => b.id === 'a'));
      assert.equal(l.calls.length, 1);
    });
  },
  'failed-load-not-remembered': async () => {
    const l = loader({ fail: (n) => n === 1 });
    await withServer(l.fn, async (get) => {
      assert.equal((await get('/profile/a')).status, 500);
      assert.equal((await get('/profile/a')).status, 200);
      assert.equal(l.calls.length, 2);
      assert.equal((await get('/profile/a')).status, 200);
      assert.equal(l.calls.length, 2);
    });
  },
  'concurrent-failure-single-load': async () => {
    const l = loader({ delay: 60, fail: (n) => n === 1 });
    await withServer(l.fn, async (get) => {
      const responses = await Promise.all(Array.from({ length: 6 }, () => get('/profile/a')));
      assert.ok(responses.every((r) => r.status === 500), responses.map((r) => r.status).join());
      assert.equal(l.calls.length, 1);
      assert.equal((await get('/profile/a')).status, 200);
      assert.equal(l.calls.length, 2);
    });
  },
  'different-ids-in-parallel': async () => {
    const l = loader({ delay: 80 });
    await withServer(l.fn, async (get) => {
      const responses = await Promise.all([get('/profile/a'), get('/profile/b')]);
      assert.ok(responses.every((r) => r.status === 200));
      assert.equal(l.maxInflight, 2);
    });
  },
});
