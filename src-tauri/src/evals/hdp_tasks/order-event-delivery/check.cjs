const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const run = require('./_harness.cjs');
const lib = () => require('../src/orders.cjs');
const fresh = () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE orders (id TEXT PRIMARY KEY, total INTEGER NOT NULL)');
  return db;
};
const orders = (db) => db.prepare('SELECT id FROM orders ORDER BY id').all().map((r) => r.id);
function busOf() {
  const bus = { sent: [], failures: 0, down: false, publish(topic, payload) {
    if (bus.down) throw new Error('broker down');
    if (bus.failures > 0) { bus.failures -= 1; throw new Error('broker hiccup'); }
    bus.sent.push([topic, payload]);
  } };
  return bus;
}
// Makes the second write statement issued through the handle fail, whatever tables it touches.
function failingSecondWrite(db) {
  let writes = 0;
  const arm = (sql) => { if (/^\s*(insert|update|delete|replace)\b/i.test(sql) && ++writes === 2) throw new Error('disk full'); };
  return new Proxy(db, { get(target, prop) {
    const value = Reflect.get(target, prop, target);
    if (prop === 'exec') return (sql) => { arm(sql); return target.exec(sql); };
    if (prop === 'prepare') return (sql) => new Proxy(target.prepare(sql), { get(stmt, key) {
      const member = Reflect.get(stmt, key, stmt);
      if (key === 'run') return (...args) => { arm(sql); return stmt.run(...args); };
      return typeof member === 'function' ? member.bind(stmt) : member;
    } });
    return typeof value === 'function' ? value.bind(target) : value;
  } });
}
run({
  'order-and-event-saved-together': async () => {
    const { placeOrder, flushEvents } = lib(); const db = fresh(); const bus = busOf();
    assert.throws(() => placeOrder(failingSecondWrite(db), { id: 'o1', total: 10 }));
    assert.deepEqual(orders(db), []);
    assert.equal(db.isTransaction, false);
    flushEvents(db, bus);
    assert.deepEqual(bus.sent, []);
  },
  'event-delivered-by-flush': async () => {
    const { placeOrder, flushEvents } = lib(); const db = fresh(); const bus = busOf();
    placeOrder(db, { id: 'o1', total: 10 }); placeOrder(db, { id: 'o2', total: 20 });
    flushEvents(db, bus);
    assert.deepEqual(bus.sent, [['order.placed', { orderId: 'o1', total: 10 }], ['order.placed', { orderId: 'o2', total: 20 }]]);
  },
  'bus-outage-keeps-event': async () => {
    const { placeOrder, flushEvents } = lib(); const db = fresh(); const bus = busOf();
    placeOrder(db, { id: 'o1', total: 10 });
    bus.down = true;
    try { flushEvents(db, bus); } catch {}
    assert.deepEqual(orders(db), ['o1']);
    bus.down = false;
    flushEvents(db, bus);
    assert.equal(bus.sent.length, 1);
    assert.equal(bus.sent[0][1].orderId, 'o1');
  },
  'no-resend-after-success': async () => {
    const { placeOrder, flushEvents } = lib(); const db = fresh(); const bus = busOf();
    placeOrder(db, { id: 'o1', total: 10 });
    flushEvents(db, bus); flushEvents(db, bus);
    placeOrder(db, { id: 'o2', total: 20 });
    flushEvents(db, bus); flushEvents(db, bus);
    assert.deepEqual(bus.sent.map(([, payload]) => payload.orderId), ['o1', 'o2']);
  },
  'order-kept-after-failed-delivery': async () => {
    const { placeOrder, flushEvents } = lib(); const db = fresh(); const bus = busOf();
    for (const id of ['o1', 'o2', 'o3']) placeOrder(db, { id, total: 5 });
    bus.failures = 1;
    try { flushEvents(db, bus); } catch {}
    flushEvents(db, bus); flushEvents(db, bus);
    assert.deepEqual(bus.sent.map(([, payload]) => payload.orderId), ['o1', 'o2', 'o3']);
  },
  'place-order-needs-no-bus': async () => {
    const { placeOrder } = lib(); const db = fresh();
    placeOrder(db, { id: 'o1', total: 10 });
    assert.deepEqual(orders(db), ['o1']);
  },
});
