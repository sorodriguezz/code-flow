async function ordersWithCustomers(db) {
  const orders = await db.orders();
  const result = [];
  for (const order of orders) {
    const [customer] = await db.customersByIds([order.customerId]);
    order.customer = customer || null;
    result.push(order);
  }
  return result;
}

module.exports = { ordersWithCustomers };
