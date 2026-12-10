function decode(after) {
  let pair;
  try { pair = JSON.parse(Buffer.from(String(after), 'base64url').toString('utf8')); } catch { pair = null; }
  if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isSafeInteger)) throw new Error('invalid cursor');
  return pair;
}
function listOrders(db, { limit = 10, after } = {}) {
  const rows = after === undefined
    ? db.prepare('SELECT id, created_at, total FROM orders ORDER BY created_at DESC, id DESC LIMIT ?').all(limit + 1)
    : db.prepare('SELECT id, created_at, total FROM orders WHERE (created_at, id) < (?, ?) ORDER BY created_at DESC, id DESC LIMIT ?').all(...decode(after), limit + 1);
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  const next = rows.length > limit ? Buffer.from(JSON.stringify([last.created_at, last.id])).toString('base64url') : null;
  return { items, next };
}
module.exports = { listOrders };
