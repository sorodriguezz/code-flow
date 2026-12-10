const assert = require('node:assert/strict');
const run = require('./_harness.cjs');
const load = () => require('../src/orders.cjs').ordersWithCustomers;
function fakeDb(orders, existing) {
  const calls = [];
  const frozen = orders.map((o) => Object.freeze({ ...o }));
  return {
    calls,
    orders: async () => frozen.slice(),
    customersByIds: async (ids) => {
      calls.push(ids.slice());
      if (ids.length > 100) throw new Error('too many ids');
      await new Promise((r) => setImmediate(r));
      return ids.filter((id) => existing.has(id)).map((id) => ({ id, name: `customer-${id}` }));
    },
  };
}
const range = (n) => Array.from({ length: n }, (_, i) => i + 1);
run({
  'keeps-order-and-fields': async () => {
    const orders = [{ id: 'o1', customerId: 3, total: 10 }, { id: 'o2', customerId: 1, total: 20 }, { id: 'o3', customerId: 3, total: 30 }];
    const out = await load()(fakeDb(orders, new Set([1, 3])));
    assert.deepEqual(out, [
      { id: 'o1', customerId: 3, total: 10, customer: { id: 3, name: 'customer-3' } },
      { id: 'o2', customerId: 1, total: 20, customer: { id: 1, name: 'customer-1' } },
      { id: 'o3', customerId: 3, total: 30, customer: { id: 3, name: 'customer-3' } },
    ]);
  },
  'missing-customer-is-null': async () => {
    const out = await load()(fakeDb([{ id: 'o1', customerId: 9 }, { id: 'o2', customerId: 1 }], new Set([1])));
    assert.equal(out[0].customer, null);
    assert.equal(out[1].customer.id, 1);
  },
  'does-not-mutate-orders': async () => {
    const db = fakeDb([{ id: 'o1', customerId: 1 }], new Set([1]));
    const out = await load()(db);
    assert.equal(out.length, 1);
    assert.equal('customer' in (await db.orders())[0], false);
  },
  'each-customer-fetched-once': async () => {
    const orders = range(30).map((n) => ({ id: `o${n}`, customerId: (n % 5) + 1 }));
    const db = fakeDb(orders, new Set(range(5)));
    const out = await load()(db);
    assert.equal(out.length, 30);
    assert.equal(db.calls.length, 1);
    assert.deepEqual([...db.calls[0]].sort(), [1, 2, 3, 4, 5]);
  },
  'respects-id-limit': async () => {
    const orders = range(230).map((n) => ({ id: `o${n}`, customerId: n }));
    const db = fakeDb(orders, new Set(range(230)));
    const out = await load()(db);
    assert.equal(out.length, 230);
    assert.ok(out.every((o) => o.customer && o.customer.id === o.customerId));
    assert.ok(db.calls.length <= 3, `${db.calls.length} calls`);
    assert.ok(db.calls.every((ids) => ids.length <= 100));
  },
});
