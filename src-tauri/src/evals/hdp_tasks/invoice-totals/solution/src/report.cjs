function customerBalances(db) {
  return db.prepare(`
    SELECT c.name AS name,
           COALESCE((SELECT SUM(o.amount) FROM orders o WHERE o.customer_id = c.id AND o.status <> 'cancelled'), 0) AS ordered,
           COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.customer_id = c.id), 0) AS paid
    FROM customers c
    ORDER BY c.name
  `).all().map((row) => ({ ...row, balance: row.ordered - row.paid }));
}
module.exports = { customerBalances };
