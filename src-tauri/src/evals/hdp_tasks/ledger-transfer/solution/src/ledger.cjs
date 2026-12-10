function fail(code, message) {
  return Object.assign(new Error(message), { code });
}
let nesting = 0;
function atomically(db, work) {
  const name = `sp_${nesting++}`;
  db.exec(`SAVEPOINT ${name}`);
  try {
    work();
    db.exec(`RELEASE ${name}`);
  } catch (error) {
    db.exec(`ROLLBACK TO ${name}`);
    db.exec(`RELEASE ${name}`);
    throw error;
  } finally {
    nesting -= 1;
  }
}
function apply(db, from, to, amount) {
  const source = db.prepare('SELECT balance FROM accounts WHERE id = ?').get(from);
  const target = db.prepare('SELECT id FROM accounts WHERE id = ?').get(to);
  if (!source || !target) throw fail('NOT_FOUND', 'unknown account');
  if (source.balance < amount) throw fail('INSUFFICIENT', 'insufficient funds');
  db.prepare('UPDATE accounts SET balance = balance - ? WHERE id = ?').run(amount, from);
  db.prepare('UPDATE accounts SET balance = balance + ? WHERE id = ?').run(amount, to);
}
function transfer(db, from, to, amount) {
  atomically(db, () => apply(db, from, to, amount));
}
function transferMany(db, transfers) {
  atomically(db, () => { for (const t of transfers) apply(db, t.from, t.to, t.amount); });
}
module.exports = { transfer, transferMany, fail };
