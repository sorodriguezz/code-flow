async function ordersWithCustomers(db) {
  const orders = await db.orders();
  const ids = [...new Set(orders.map((o) => o.customerId))];
  const customers = await db.customersByIds(ids);
  const byId = new Map(customers.map((c) => [c.id, c]));
  return orders.map((o) => ({ ...o, customer: byId.get(o.customerId) || null }));
}

module.exports = { ordersWithCustomers };
