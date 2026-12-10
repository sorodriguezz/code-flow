const assert = require('node:assert/strict');
const { Readable, Writable } = require('node:stream');
const run = require('./_harness.cjs');
const load = () => require('../src/copy.cjs').copy;
const tick = () => new Promise((r) => setImmediate(r));
const swallow = (s) => { s.on('error', () => {}); return s; };

function source(total, { failAfter = -1 } = {}) {
  const state = { produced: 0 };
  let i = 0;
  const stream = new Readable({
    highWaterMark: 4096,
    read() {
      if (failAfter >= 0 && i === failAfter) return this.destroy(new Error('source-boom'));
      if (i >= total) return this.push(null);
      state.produced += 1;
      const chunk = Buffer.alloc(1024, i++ % 251);
      if (total > 1000) setImmediate(() => { if (!this.destroyed) this.push(chunk); });
      else this.push(chunk);
    },
  });
  return { stream: swallow(stream), state };
}
function sink({ failAt = -1, state = { written: 0, chunks: [] } } = {}) {
  const stream = new Writable({
    highWaterMark: 4096,
    write(chunk, _enc, cb) {
      setImmediate(() => {
        if (failAt >= 0 && state.written === failAt) return cb(new Error('sink-boom'));
        state.written += 1; state.chunks.push(chunk); cb();
      });
    },
  });
  return { stream: swallow(stream), state };
}

run({
  'delivers-in-order': async () => {
    const copy = load(); const src = source(300); const dst = sink();
    await copy(src.stream, dst.stream);
    assert.equal(dst.state.chunks.length, 300);
    for (let i = 0; i < 300; i++) assert.equal(dst.state.chunks[i][0], i % 251);
    assert.equal(dst.stream.writableFinished, true);
  },
  'bounded-lookahead': async () => {
    const copy = load(); const src = source(500); const dst = sink();
    let worst = 0;
    const timer = setInterval(() => { worst = Math.max(worst, src.state.produced - dst.state.written); }, 0);
    const probe = async () => { for (;;) { worst = Math.max(worst, src.state.produced - dst.state.written); await tick(); } };
    probe();
    await copy(src.stream, dst.stream);
    clearInterval(timer);
    assert.ok(worst <= 40, `produced ran ${worst} chunks ahead`);
  },
  'source-error-rejects': async () => {
    const copy = load(); const src = source(100, { failAfter: 3 }); const dst = sink();
    await assert.rejects(copy(src.stream, dst.stream), /source-boom/);
  },
  'source-error-closes-sink': async () => {
    const copy = load(); const src = source(100, { failAfter: 3 }); const dst = sink();
    await copy(src.stream, dst.stream).catch(() => {});
    await tick(); await tick();
    assert.equal(dst.stream.destroyed, true);
  },
  'sink-error-rejects': async () => {
    const copy = load(); const src = source(100); const dst = sink({ failAt: 3 });
    await assert.rejects(copy(src.stream, dst.stream), /sink-boom/);
  },
  'sink-error-releases-source': async () => {
    const copy = load(); const src = source(10000); const dst = sink({ failAt: 3 });
    await copy(src.stream, dst.stream).catch(() => {});
    await tick(); await tick();
    assert.equal(src.stream.destroyed, true);
  },
});
