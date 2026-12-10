const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const run = require('./_harness.cjs');
const load = () => require('../src/products.cjs').search;
const ROWS = [["Blue Mug", 12, 300, 4], ["100% Juice", 5, 100, 2], ["100 Apples", 9, 200, 3], ["O'Brien Hat", 30, 500, 15], ["a_b Cable", 7, 400, 1], ["axb Plug", 8, 150, 2]];
function fresh() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT, price INTEGER, created_at INTEGER, cost INTEGER)');
  const ins = db.prepare('INSERT INTO products(name, price, created_at, cost) VALUES (?, ?, ?, ?)');
  for (const r of ROWS) ins.run(...r);
  return db;
}
const names = (rows) => rows.map((r) => r.name);
const intact = (db) => assert.equal(db.prepare('SELECT count(*) AS n FROM products').get().n, ROWS.length);
run({
  'q-quote-safe': async () => {
    const search = load(); const db = fresh();
    assert.deepEqual(names(search(db, { q: "o'brien" })), ["O'Brien Hat"]);
    assert.deepEqual(search(db, { q: "' OR '1'='1" }), []);
    assert.deepEqual(search(db, { q: "x'; DROP TABLE products; --" }), []);
    intact(db);
  },
  'sorts-work': async () => {
    const search = load(); const db = fresh();
    const model = (idx, dir) => ROWS.slice().sort((x, y) => (x[idx] < y[idx] ? -1 : 1) * (dir === 'desc' ? -1 : 1)).map((r) => r[0]);
    assert.deepEqual(names(search(db, {})), model(0, 'asc'));
    assert.deepEqual(names(search(db, { sort: 'price', dir: 'desc' })), model(1, 'desc'));
    assert.deepEqual(names(search(db, { sort: 'price' })), model(1, 'asc'));
    assert.deepEqual(names(search(db, { sort: 'created', dir: 'asc' })), model(2, 'asc'));
    assert.deepEqual(names(search(db, { sort: 'created', dir: 'desc' })), model(2, 'desc'));
    assert.deepEqual(names(search(db, { sort: 'name', dir: 'desc' })), model(0, 'desc'));
    assert.deepEqual(Object.keys(search(db, {})[0]).sort(), ['id', 'name', 'price']);
  },
  'like-wildcards-literal': async () => {
    const search = load(); const db = fresh();
    assert.deepEqual(names(search(db, { q: '100%' })), ['100% Juice']);
    assert.deepEqual(names(search(db, { q: 'a_b' })), ['a_b Cable']);
    assert.deepEqual(search(db, { q: '%' }).length, 1);
  },
  'unsupported-sort-rejected': async () => {
    const search = load(); const db = fresh();
    for (const sort of ['cost', 'rowid', 'created_at', 'nonsense', '']) assert.throws(() => search(db, { sort }), Error, sort);
  },
  'sort-injection-blocked': async () => {
    const search = load(); const db = fresh();
    for (const sort of ['price; DROP TABLE products', '(SELECT cost)', 'price, cost', 'name COLLATE nocase', 'name--', 'case when 1 then name end']) assert.throws(() => search(db, { sort }), Error, sort);
    intact(db);
  },
  'dir-injection-blocked': async () => {
    const search = load(); const db = fresh();
    for (const dir of ['asc; DELETE FROM products', 'desc, cost', '', 'up', 'asc --']) assert.throws(() => search(db, { dir }), Error, dir);
    intact(db);
    assert.ok(search(db, { dir: 'DESC' }).length > 0);
  },
});
