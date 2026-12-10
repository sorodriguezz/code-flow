function consume(db, event, ack) {
  const seen = db.prepare('SELECT 1 FROM inbox WHERE id = ?').get(event.id);
  if (!seen) {
    db.prepare('INSERT INTO inbox(id) VALUES (?)').run(event.id);
    db.prepare('INSERT INTO effects(amount) VALUES (?)').run(event.amount);
  }
  ack();
}
module.exports = { consume };
