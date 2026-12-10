const assert = require('node:assert/strict');
const run = require('./_harness.cjs');
const load = () => require('../src/queue.cjs').createQueue;
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); await new Promise((r) => setTimeout(r, 12)); };
const pendingProbe = (promise) => { const s = { state: 'pending', error: null }; promise.then(() => { s.state = 'resolved'; }, (e) => { s.state = 'rejected'; s.error = e; }); return s; };

// A process() whose jobs only finish when the test releases them.
function gated() {
  const started = []; const releases = new Map();
  const process = (job) => { started.push(job); return new Promise((resolve) => releases.set(job, resolve)); };
  const release = (job) => { releases.get(job)(); releases.delete(job); };
  return { started, process, release, releaseAll: () => { for (const j of [...releases.keys()]) release(j); } };
}

run({
  'runs-everything-in-order': async () => {
    const seen = [];
    const q = load()({ process: async (j) => { await new Promise((r) => setImmediate(r)); seen.push(j); }, concurrency: 1, maxPending: 3, onError: () => {} });
    for (let i = 0; i < 40; i++) await q.submit(i);
    await q.close();
    assert.deepEqual(seen, Array.from({ length: 40 }, (_, i) => i));
  },
  'concurrency-cap': async () => {
    let inflight = 0; let max = 0; let done = 0;
    const q = load()({ process: async () => { inflight++; max = Math.max(max, inflight); await new Promise((r) => setImmediate(r)); inflight--; done++; }, concurrency: 3, maxPending: 5, onError: () => {} });
    await Promise.all(Array.from({ length: 30 }, (_, i) => q.submit(i)));
    await q.close();
    assert.equal(done, 30);
    assert.equal(max, 3);
  },
  'waits-when-full': async () => {
    const g = gated();
    const q = load()({ process: g.process, concurrency: 2, maxPending: 3, onError: () => {} });
    for (let i = 0; i < 5; i++) await q.submit(i);
    const sixth = pendingProbe(q.submit(5));
    await flush();
    assert.equal(sixth.state, 'pending');
    assert.deepEqual(g.started, [0, 1]);
    g.release(0);
    await flush();
    assert.equal(sixth.state, 'resolved');
    assert.deepEqual(g.started, [0, 1, 2]);
    g.releaseAll(); await flush(); g.releaseAll(); await flush(); g.releaseAll();
    await q.close();
  },
  'bounded-under-flood': async () => {
    const maxPending = 10;
    let accepted = 0; let started = 0; let worst = 0;
    const sample = () => { worst = Math.max(worst, accepted - started); };
    const q = load()({ process: async () => { started++; sample(); await new Promise((r) => setImmediate(r)); }, concurrency: 2, maxPending, onError: () => {} });
    const all = Array.from({ length: 1000 }, (_, i) => q.submit(i).then(() => { accepted++; sample(); }));
    await Promise.all(all);
    await q.close();
    assert.equal(started, 1000);
    assert.ok(worst <= maxPending + 2, `${worst} accepted jobs were waiting`);
  },
  'failing-job-does-not-stop': async () => {
    const done = []; const errors = [];
    const q = load()({ process: async (j) => { if (j === 2) throw new Error('bad job'); done.push(j); }, concurrency: 1, maxPending: 2, onError: (e, job) => errors.push([e.message, job]) });
    for (let i = 0; i < 6; i++) await q.submit(i);
    await q.close();
    assert.deepEqual(done, [0, 1, 3, 4, 5]);
    assert.deepEqual(errors, [['bad job', 2]]);
  },
  'close-waits-and-rejects-later': async () => {
    const g = gated();
    const q = load()({ process: g.process, concurrency: 1, maxPending: 2, onError: () => {} });
    await q.submit('a'); await q.submit('b');
    const closing = pendingProbe(q.close());
    await flush();
    assert.equal(closing.state, 'pending');
    await assert.rejects(q.submit('late'), (e) => e.code === 'CLOSED');
    g.release('a'); await flush();
    assert.equal(closing.state, 'pending');
    g.release('b'); await flush();
    assert.equal(closing.state, 'resolved');
    assert.deepEqual(g.started, ['a', 'b']);
  },
  'close-releases-waiting-producers': async () => {
    const g = gated();
    const q = load()({ process: g.process, concurrency: 1, maxPending: 1, onError: () => {} });
    await q.submit(0); await q.submit(1);
    const waiting = pendingProbe(q.submit(2));
    await flush();
    assert.equal(waiting.state, 'pending');
    const closing = pendingProbe(q.close());
    await flush();
    assert.equal(waiting.state, 'rejected');
    assert.equal(waiting.error.code, 'CLOSED');
    g.release(0); await flush(); g.release(1); await flush();
    assert.equal(closing.state, 'resolved');
    assert.deepEqual(g.started, [0, 1]);
  },
});
