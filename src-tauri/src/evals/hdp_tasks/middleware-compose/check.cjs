const assert = require('node:assert/strict');
const run = require('./_harness.cjs');
const load = () => require('../src/compose.cjs').compose;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
run({
  'onion-order': async () => {
    const log = [];
    const mw = (name, ms) => async (ctx, next) => { log.push(`${name}>`); await wait(ms); await next(); await wait(ms); log.push(`<${name}`); };
    await load()([mw('a', 3), mw('b', 1), mw('c', 2)])({});
    assert.deepEqual(log, ['a>', 'b>', 'c>', '<c', '<b', '<a']);
  },
  'short-circuit': async () => {
    const log = [];
    await load()([async (c, next) => { log.push(1); await next(); }, async () => { log.push(2); }, async () => { log.push(3); }])({});
    assert.deepEqual(log, [1, 2]);
  },
  'errors-propagate': async () => {
    const boom = new Error('boom');
    await assert.rejects(load()([async (c, next) => next(), async () => { await wait(1); throw boom; }])({}), (e) => e === boom);
    const late = new Error('late');
    await assert.rejects(load()([async (c, next) => { await next(); throw late; }, async () => {}])({}), (e) => e === late);
  },
  'next-twice-rejects': async () => {
    let tail = 0;
    await assert.rejects(load()([async (c, next) => { await next(); await next(); }, async () => { tail += 1; }])({}), (e) => e instanceof Error);
    assert.equal(tail, 1);
  },
  'settles-after-chain': async () => {
    let done = false;
    await load()([async (c, next) => { await next(); await wait(10); done = true; }, async () => { await wait(5); }])({});
    assert.equal(done, true);
  },
});
