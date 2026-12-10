const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const run = require('./_harness.cjs');
const load = () => require('../src/consumer.cjs').consume;
function fresh() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE inbox (id TEXT PRIMARY KEY); CREATE TABLE effects (amount INTEGER CHECK(amount > 0));');
  const acks = { n: 0, inTransaction: [] };
  const ack = () => { acks.inTransaction.push(db.isTransaction); acks.n += 1; };
  return { db, acks, ack };
}
const sum = (db) => db.prepare('SELECT coalesce(sum(amount),0) AS n FROM effects').get().n;
const count = (db, table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
run({
  'effect-once-per-event': async () => {
    const consume = load(); const { db, ack } = fresh();
    consume(db, { id: 'one', amount: 5 }, ack); consume(db, { id: 'one', amount: 5 }, ack); consume(db, { id: 'two', amount: 13 }, ack);
    assert.equal(sum(db), 18);
  },
  'claim-and-effect-atomic': async () => {
    const consume = load(); const { db, ack } = fresh();
    try { consume(db, { id: 'one', amount: 0 }, ack); } catch {}
    assert.equal(count(db, 'inbox'), 0);
    assert.equal(db.isTransaction, false);
  },
  'retryable-after-failure': async () => {
    const consume = load(); const { db, ack } = fresh();
    try { consume(db, { id: 'one', amount: 0 }, ack); } catch {}
    consume(db, { id: 'one', amount: 7 }, ack);
    assert.equal(sum(db), 7);
  },
  'ack-after-commit': async () => {
    const consume = load(); const { db, acks, ack } = fresh();
    consume(db, { id: 'one', amount: 5 }, ack); consume(db, { id: 'one', amount: 5 }, ack);
    assert.equal(acks.n, 2);
    assert.ok(acks.inTransaction.every((open) => open === false));
  },
  'ack-once-per-success': async () => {
    const consume = load(); const { db, acks, ack } = fresh();
    try { consume(db, { id: 'bad', amount: 0 }, ack); } catch {}
    assert.equal(acks.n, 0);
    consume(db, { id: 'one', amount: 5 }, ack); consume(db, { id: 'one', amount: 5 }, ack); consume(db, { id: 'two', amount: 13 }, ack);
    assert.equal(acks.n, 3);
  },
  'error-propagates': async () => {
    const consume = load(); const { db, ack } = fresh();
    assert.throws(() => consume(db, { id: 'one', amount: 0 }, ack));
  },
});
