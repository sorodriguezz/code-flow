const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const run = require('./_harness.cjs');
const load = () => require('../src/score.cjs').scoreAll;
const range = (n) => Array.from({ length: n }, (_, i) => i);
const spin = (ms) => { const end = performance.now() + ms; while (performance.now() < end); };

run({
  'complete-and-in-order': async () => {
    const out = await load()(range(500), (r) => r * 2 + 1);
    assert.deepEqual(out, range(500).map((r) => r * 2 + 1));
    assert.deepEqual(await load()([], (r) => r), []);
  },
  'score-once-per-record': async () => {
    const seen = new Map();
    await load()(range(300), (r) => { seen.set(r, (seen.get(r) || 0) + 1); return r; });
    assert.equal(seen.size, 300);
    assert.ok([...seen.values()].every((n) => n === 1));
  },
  'yields-to-event-loop': async () => {
    let turns = 0; let alive = true;
    const probe = () => { turns += 1; if (alive) setImmediate(probe); };
    setImmediate(probe);
    await new Promise((r) => setImmediate(r));
    let longest = 0; let run_ = 0; let lastTurn = turns;
    const out = await load()(range(300), (r) => {
      if (turns !== lastTurn) { lastTurn = turns; run_ = 0; }
      run_ += 1; longest = Math.max(longest, run_);
      spin(1);
      return r;
    });
    alive = false;
    assert.equal(out.length, 300);
    assert.ok(longest <= 75, `${longest} consecutive score calls without yielding`);
  },
  'error-stops-and-rejects': async () => {
    const boom = new Error('bad record');
    let calls = 0;
    await assert.rejects(load()(range(200), (r) => { calls += 1; if (r === 7) throw boom; return r; }), (e) => e === boom);
    const after = calls;
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(calls, after);
    assert.equal(after, 8);
  },
  'overlapping-calls-independent': async () => {
    const [a, b] = await Promise.all([load()(range(120), (r) => `a${r}`), load()(range(90), (r) => `b${r}`)]);
    assert.deepEqual(a, range(120).map((r) => `a${r}`));
    assert.deepEqual(b, range(90).map((r) => `b${r}`));
  },
});
