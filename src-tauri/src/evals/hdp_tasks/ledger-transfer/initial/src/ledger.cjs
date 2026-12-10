function fail(code, message) {
  return Object.assign(new Error(message), { code });
}
function transfer(db, from, to, amount) {
  db.prepare('UPDATE accounts SET balance = balance - ? WHERE id = ?').run(amount, from);
  db.prepare('UPDATE accounts SET balance = balance + ? WHERE id = ?').run(amount, to);
}
function transferMany(db, transfers) {
  for (const t of transfers) transfer(db, t.from, t.to, t.amount);
}
module.exports = { transfer, transferMany, fail };
