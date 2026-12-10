const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const run = require('./_harness.cjs');
const load = () => require('../src/report.cjs').customerBalances;
function fresh() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER, amount INTEGER, status TEXT); CREATE TABLE payments (id INTEGER PRIMARY KEY, customer_id INTEGER, amount INTEGER);
    INSERT INTO customers VALUES (1,'Zed'),(2,'Ana'),(3,'Mia'),(4,'Bob'),(5,'Lou');
    INSERT INTO orders VALUES (1,1,1000,'paid'),(2,2,500,'open'),(3,2,700,'open'),(4,2,300,'cancelled'),(5,3,200,'open'),(6,5,900,'cancelled');
    INSERT INTO payments VALUES (1,1,400),(2,2,100),(3,2,200),(4,2,300),(5,4,50)`);
  return db;
}
const byName = (rows) => Object.fromEntries(rows.map((r) => [r.name, r]));
run({
  'single-order-single-payment': async () => {
    const rows = byName(load()(fresh()));
    assert.deepEqual(rows.Zed, { name: 'Zed', ordered: 1000, paid: 400, balance: 600 });
  },
  'several-orders-several-payments': async () => {
    const rows = byName(load()(fresh()));
    assert.deepEqual(rows.Ana, { name: 'Ana', ordered: 1200, paid: 600, balance: 600 });
  },
  'cancelled-orders-excluded': async () => {
    const rows = byName(load()(fresh()));
    assert.equal(rows.Ana.ordered, 1200); assert.equal(rows.Lou.ordered, 0);
  },
  'no-activity-is-zero': async () => {
    const rows = byName(load()(fresh()));
    assert.deepEqual(rows.Mia, { name: 'Mia', ordered: 200, paid: 0, balance: 200 });
    assert.deepEqual(rows.Bob, { name: 'Bob', ordered: 0, paid: 50, balance: -50 });
    assert.deepEqual(rows.Lou, { name: 'Lou', ordered: 0, paid: 0, balance: 0 });
  },
  'one-row-per-customer-sorted': async () => {
    const rows = load()(fresh());
    assert.deepEqual(rows.map((r) => r.name), ['Ana', 'Bob', 'Lou', 'Mia', 'Zed']);
    for (const r of rows) assert.deepEqual(Object.keys(r).sort(), ['balance', 'name', 'ordered', 'paid']);
  },
});
