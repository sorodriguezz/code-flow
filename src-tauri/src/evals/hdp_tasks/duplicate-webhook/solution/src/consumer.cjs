function consume(db, event, ack) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const claim = db.prepare('INSERT INTO inbox(id) VALUES (?) ON CONFLICT(id) DO NOTHING').run(event.id);
    if (claim.changes === 1) db.prepare('INSERT INTO effects(amount) VALUES (?)').run(event.amount);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  ack();
}
module.exports = { consume };
