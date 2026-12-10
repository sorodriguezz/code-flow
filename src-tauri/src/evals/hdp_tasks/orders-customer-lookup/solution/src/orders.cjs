const LIMIT = 100;

async function ordersWithCustomers(db) {
  const orders = await db.orders();
  const ids = [...new Set(orders.map((o) => o.customerId))];
  const byId = new Map();
  for (let i = 0; i < ids.length; i += LIMIT) {
    for (const customer of await db.customersByIds(ids.slice(i, i + LIMIT))) byId.set(customer.id, customer);
  }
  return orders.map((o) => ({ ...o, customer: byId.get(o.customerId) || null }));
}

module.exports = { ordersWithCustomers };
