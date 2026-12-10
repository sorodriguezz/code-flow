const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const run = require('./_harness.cjs');
const load = () => require('../src/orders.cjs').listOrders;
function fresh(n, perSecond) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL, total INTEGER NOT NULL); CREATE INDEX orders_feed ON orders(created_at, id);');
  const ins = db.prepare('INSERT INTO orders(created_at, total) VALUES (?, ?)');
  for (let i = 0; i < n; i += 1) ins.run(1000 + Math.floor(i / perSecond), i * 3);
  return db;
}
function walk(list, db, limit, between = {}) {
  const seen = []; let after; let page = 0;
  for (;;) {
    const res = list(db, after === undefined ? { limit } : { limit, after });
    assert.ok(Array.isArray(res.items));
    seen.push(...res.items.map((o) => o.id));
    if (res.next === null) return seen;
    assert.equal(typeof res.next, 'string');
    page += 1; assert.ok(page < 100, 'does not terminate');
    if (between[page]) between[page](res.items);
    after = res.next;
  }
}
const unique = (a) => new Set(a).size === a.length;
run({
  'first-page-shape': async () => {
    const list = load(); const db = fresh(25, 4);
    const res = list(db, { limit: 10 });
    assert.equal(res.items.length, 10); assert.equal(typeof res.next, 'string');
    assert.deepEqual(Object.keys(res.items[0]).sort(), ['created_at', 'id', 'total']);
    for (let i = 1; i < 10; i += 1) assert.ok(res.items[i - 1].created_at >= res.items[i].created_at);
    assert.equal(res.items[0].created_at, 1000 + Math.floor(24 / 4));
  },
  'walk-everything-once-with-ties': async () => {
    const list = load(); const db = fresh(53, 5);
    const seen = walk(list, db, 7);
    assert.equal(seen.length, 53); assert.ok(unique(seen));
    const at = new Map(db.prepare('SELECT id, created_at FROM orders').all().map((o) => [o.id, o.created_at]));
    for (let i = 1; i < seen.length; i += 1) assert.ok(at.get(seen[i - 1]) >= at.get(seen[i]));
  },
  'last-page-ends': async () => {
    const list = load();
    assert.equal(list(fresh(20, 3), { limit: 20 }).next, null);
    const db = fresh(20, 3); const first = list(db, { limit: 10 });
    const second = list(db, { limit: 10, after: first.next });
    assert.equal(second.items.length, 10); assert.equal(second.next, null);
    assert.deepEqual(list(fresh(0, 1), { limit: 5 }), { items: [], next: null });
  },
  'stable-under-inserts': async () => {
    const list = load(); const db = fresh(40, 6);
    const original = db.prepare('SELECT id FROM orders').all().map((o) => o.id);
    const seen = walk(list, db, 8, {
      1: () => { for (let i = 0; i < 5; i += 1) db.prepare('INSERT INTO orders(created_at, total) VALUES (?, 1)').run(5000 + i); },
      2: (items) => { db.prepare('INSERT INTO orders(created_at, total) VALUES (?, 1)').run(items[items.length - 1].created_at); },
    });
    assert.ok(unique(seen), 'repeats');
    for (const id of original) assert.ok(seen.includes(id), `skipped ${id}`);
  },
  'stable-under-deletes': async () => {
    const list = load(); const db = fresh(40, 6); let gone = [];
    const seen = walk(list, db, 8, { 1: (items) => { gone = [items[0].id, items[1].id, 3, 11]; for (const id of gone) db.prepare('DELETE FROM orders WHERE id = ?').run(id); } });
    assert.ok(unique(seen), 'repeats');
    const remaining = db.prepare('SELECT id FROM orders').all().map((o) => o.id);
    for (const id of remaining) assert.ok(seen.includes(id), `skipped ${id}`);
  },
  'rejects-foreign-token': async () => {
    const list = load(); const db = fresh(20, 3);
    for (const bad of ['not-a-token', 'zzz', '{"a":1}', '%%%']) assert.throws(() => list(db, { limit: 5, after: bad }), Error);
  },
});
