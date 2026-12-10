const assert = require('node:assert/strict');
const run = require('./_harness.cjs');
const lib = () => require('../src/orders.cjs');
const order = { id: 'o1', amountCents: 1250, currency: 'EUR', customer: { name: 'Ada', email: 'ada@example.com' } };
run({
  'legacy-response-fields-kept': async () => {
    const out = lib().serializeOrder(order);
    assert.equal(out.id, 'o1'); assert.equal(out.total, 12.5); assert.equal(out.customer, 'Ada');
  },
  'new-response-fields': async () => {
    const out = lib().serializeOrder(order);
    assert.equal(out.currency, 'EUR'); assert.equal(out.customerEmail, 'ada@example.com');
  },
  'new-request-accepted': async () => {
    const out = lib().parseOrderRequest({ items: ['a', 'b'], customer: 'Ada', currency: 'EUR', customerEmail: 'ada@example.com' });
    assert.deepEqual(out.items, ['a', 'b']); assert.equal(out.customerName, 'Ada');
    assert.equal(out.currency, 'EUR'); assert.equal(out.customerEmail, 'ada@example.com');
  },
  'old-request-accepted': async () => {
    const out = lib().parseOrderRequest({ items: ['a'], customer: 'Ada' });
    assert.deepEqual(out.items, ['a']); assert.equal(out.customerName, 'Ada'); assert.equal(out.currency, 'USD');
  },
  'unknown-request-fields-ignored': async () => {
    const out = lib().parseOrderRequest({ items: ['a'], customer: 'Ada', currency: 'EUR', customerEmail: 'a@b.io', loyaltyTier: 'gold' });
    assert.equal(out.customerName, 'Ada'); assert.equal(out.currency, 'EUR');
  },
});
