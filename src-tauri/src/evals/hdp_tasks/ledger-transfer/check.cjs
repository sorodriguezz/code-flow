const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const run = require('./_harness.cjs');
const load = () => require('../src/ledger.cjs');
function fresh() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE accounts (id TEXT PRIMARY KEY, balance INTEGER NOT NULL CHECK(balance >= 0)); CREATE TABLE audit (note TEXT);');
  db.exec("INSERT INTO accounts VALUES ('a', 100), ('b', 50), ('c', 0)");
  return db;
}
const balances = (db) => Object.fromEntries(db.prepare('SELECT id, balance FROM accounts ORDER BY id').all().map((r) => [r.id, r.balance]));
const START = { a: 100, b: 50, c: 0 };
const codeOf = (fn) => { try { fn(); } catch (e) { return e.code; } return 'none'; };
run({
  'moves-money': async () => {
    const { transfer } = load(); const db = fresh();
    transfer(db, 'a', 'b', 30);
    assert.deepEqual(balances(db), { a: 70, b: 80, c: 0 });
    assert.equal(db.isTransaction, false);
  },
  'failures-are-atomic': async () => {
    const { transfer } = load(); const db = fresh();
    assert.equal(codeOf(() => transfer(db, 'c', 'a', 5)), 'INSUFFICIENT');
    assert.deepEqual(balances(db), START);
    assert.equal(codeOf(() => transfer(db, 'a', 'zzz', 5)), 'NOT_FOUND');
    assert.deepEqual(balances(db), START);
    assert.equal(codeOf(() => transfer(db, 'zzz', 'a', 5)), 'NOT_FOUND');
    assert.deepEqual(balances(db), START);
  },
  'no-open-transaction-after-failure': async () => {
    const { transfer } = load(); const db = fresh();
    assert.equal(codeOf(() => transfer(db, 'c', 'a', 5)), 'INSUFFICIENT');
    assert.equal(db.isTransaction, false);
    transfer(db, 'a', 'c', 10);
    assert.deepEqual(balances(db), { a: 90, b: 50, c: 10 });
  },
  'batch-is-all-or-nothing': async () => {
    const { transferMany } = load(); const db = fresh();
    assert.equal(codeOf(() => transferMany(db, [{ from: 'a', to: 'b', amount: 10 }, { from: 'b', to: 'c', amount: 20 }, { from: 'c', to: 'a', amount: 999 }])), 'INSUFFICIENT');
    assert.deepEqual(balances(db), START); assert.equal(db.isTransaction, false);
    transferMany(db, [{ from: 'a', to: 'b', amount: 10 }, { from: 'b', to: 'c', amount: 20 }]);
    assert.deepEqual(balances(db), { a: 90, b: 40, c: 20 }); assert.equal(db.isTransaction, false);
  },
  'works-inside-callers-transaction': async () => {
    const { transfer } = load(); const db = fresh();
    db.exec('BEGIN');
    transfer(db, 'a', 'b', 30);
    assert.equal(db.isTransaction, true);
    assert.deepEqual(balances(db), { a: 70, b: 80, c: 0 });
    db.exec('ROLLBACK');
    assert.deepEqual(balances(db), START);
  },
  'failed-call-keeps-callers-work': async () => {
    const { transfer } = load(); const db = fresh();
    db.exec('BEGIN');
    db.exec("INSERT INTO audit VALUES ('started')");
    transfer(db, 'a', 'b', 10);
    assert.equal(codeOf(() => transfer(db, 'c', 'a', 5)), 'INSUFFICIENT');
    assert.equal(db.isTransaction, true);
    db.exec('COMMIT');
    assert.equal(db.prepare('SELECT count(*) AS n FROM audit').get().n, 1);
    assert.deepEqual(balances(db), { a: 90, b: 60, c: 0 });
  },
  'batch-inside-callers-transaction': async () => {
    const { transferMany } = load(); const db = fresh();
    db.exec('BEGIN');
    transferMany(db, [{ from: 'a', to: 'b', amount: 10 }]);
    assert.equal(codeOf(() => transferMany(db, [{ from: 'a', to: 'c', amount: 5 }, { from: 'c', to: 'a', amount: 500 }])), 'INSUFFICIENT');
    assert.equal(db.isTransaction, true);
    db.exec('COMMIT');
    assert.deepEqual(balances(db), { a: 90, b: 60, c: 0 });
    db.exec('BEGIN'); transferMany(db, [{ from: 'a', to: 'c', amount: 1 }]); db.exec('ROLLBACK');
    assert.deepEqual(balances(db), { a: 90, b: 60, c: 0 });
  },
});
