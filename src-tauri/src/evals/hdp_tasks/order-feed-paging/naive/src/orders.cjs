function listOrders(db, { limit = 10, after } = {}) {
  const offset = after === undefined ? 0 : Number(after);
  if (!Number.isInteger(offset) || offset < 0) throw new Error('invalid cursor');
  const rows = db.prepare('SELECT id, created_at, total FROM orders ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?').all(limit + 1, offset);
  return { items: rows.slice(0, limit), next: rows.length > limit ? String(offset + limit) : null };
}
module.exports = { listOrders };
