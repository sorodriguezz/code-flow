function customerBalances(db) {
  return db.prepare(`
    SELECT c.name AS name, SUM(o.amount) AS ordered, SUM(p.amount) AS paid, SUM(o.amount) - SUM(p.amount) AS balance
    FROM customers c
    LEFT JOIN orders o ON o.customer_id = c.id
    LEFT JOIN payments p ON p.customer_id = c.id
    GROUP BY c.id
    ORDER BY c.name
  `).all();
}
module.exports = { customerBalances };
