function ensureSchema(db) {
  db.exec('CREATE TABLE IF NOT EXISTS pending_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, topic TEXT NOT NULL, payload TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0)');
}

function placeOrder(db, order) {
  ensureSchema(db);
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('INSERT INTO orders(id, total) VALUES (?, ?)').run(order.id, order.total);
    db.prepare('INSERT INTO pending_events(topic, payload) VALUES (?, ?)')
      .run('order.placed', JSON.stringify({ orderId: order.id, total: order.total }));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function flushEvents(db, bus) {
  ensureSchema(db);
  const rows = db.prepare('SELECT seq, topic, payload FROM pending_events WHERE delivered = 0 ORDER BY seq').all();
  for (const row of rows) {
    bus.publish(row.topic, JSON.parse(row.payload));
    db.prepare('UPDATE pending_events SET delivered = 1 WHERE seq = ?').run(row.seq);
  }
}

module.exports = { placeOrder, flushEvents };
