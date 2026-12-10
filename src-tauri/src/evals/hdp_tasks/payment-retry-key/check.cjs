const assert = require('node:assert/strict');
const run = require('./_harness.cjs');
const load = () => require('../src/payments.cjs').createPayments;
const tick = () => new Promise((resolve) => setImmediate(resolve));
function gatewayOf() {
  const gateway = { charges: [], failNext: false, hold: null, async charge(body) {
    gateway.charges.push(body);
    if (gateway.hold) await gateway.hold;
    if (gateway.failNext) { gateway.failNext = false; throw new Error('gateway down'); }
    return `pay-${gateway.charges.length}`;
  } };
  return gateway;
}
const body = { accountId: 'acc-1', amount: 500 };
run({
  'charge-once-on-sequential-retry': async () => {
    const gateway = gatewayOf(); const payments = load()(gateway);
    await payments.create('k1', { ...body }); await payments.create('k1', { ...body });
    assert.equal(gateway.charges.length, 1);
  },
  'replay-returns-same-response': async () => {
    const payments = load()(gatewayOf());
    const first = await payments.create('k1', { ...body }); const second = await payments.create('k1', { ...body });
    assert.equal(first.status, 201); assert.equal(first.body.amount, 500); assert.ok(first.body.paymentId);
    assert.deepEqual(second, first);
  },
  'different-keys-charge-separately': async () => {
    const gateway = gatewayOf(); const payments = load()(gateway);
    const a = await payments.create('k1', { ...body }); const b = await payments.create('k2', { ...body });
    assert.equal(gateway.charges.length, 2); assert.notEqual(a.body.paymentId, b.body.paymentId);
  },
  'key-reuse-different-body-rejected': async () => {
    const gateway = gatewayOf(); const payments = load()(gateway);
    await payments.create('k1', { ...body });
    const other = await payments.create('k1', { accountId: 'acc-1', amount: 900 });
    assert.equal(other.status, 422); assert.equal(gateway.charges.length, 1);
  },
  'in-flight-duplicate-charges-once': async () => {
    const gateway = gatewayOf(); let release; gateway.hold = new Promise((resolve) => { release = resolve; });
    const payments = load()(gateway);
    const first = payments.create('k1', { ...body }); await tick();
    const second = payments.create('k1', { ...body }); await tick();
    release();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(gateway.charges.length, 1); assert.deepEqual(a, b);
  },
  'failed-charge-retryable': async () => {
    const gateway = gatewayOf(); const payments = load()(gateway);
    gateway.failNext = true;
    await assert.rejects(payments.create('k1', { ...body }), /gateway down/);
    const retry = await payments.create('k1', { ...body });
    assert.equal(retry.status, 201); assert.equal(gateway.charges.length, 2);
  },
});
