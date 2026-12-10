function consume(db, event, ack) {
  db.prepare('INSERT INTO effects(amount) VALUES (?)').run(event.amount);
  ack();
}
module.exports = { consume };
