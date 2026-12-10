function fail(code, message) {
  return Object.assign(new Error(message), { code });
}
function apply(db, from, to, amount) {
  const source = db.prepare('SELECT balance FROM accounts WHERE id = ?').get(from);
  const target = db.prepare('SELECT id FROM accounts WHERE id = ?').get(to);
  if (!source || !target) throw fail('NOT_FOUND', 'unknown account');
  if (source.balance < amount) throw fail('INSUFFICIENT', 'insufficient funds');
  db.prepare('UPDATE accounts SET balance = balance - ? WHERE id = ?').run(amount, from);
  db.prepare('UPDATE accounts SET balance = balance + ? WHERE id = ?').run(amount, to);
}
function atomically(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try { work(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
}
function transfer(db, from, to, amount) {
  atomically(db, () => apply(db, from, to, amount));
}
function transferMany(db, transfers) {
  atomically(db, () => { for (const t of transfers) apply(db, t.from, t.to, t.amount); });
}
module.exports = { transfer, transferMany, fail };
