function listOrders(db, { limit = 10, after } = {}) {
  const items = db.prepare('SELECT id, created_at, total FROM orders ORDER BY created_at DESC LIMIT ?').all(limit);
  return { items, next: null };
}
module.exports = { listOrders };
