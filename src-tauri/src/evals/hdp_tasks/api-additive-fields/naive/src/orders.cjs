function serializeOrder(order) {
  return {
    id: order.id,
    total: order.amountCents / 100,
    customer: order.customer.name,
    currency: order.currency,
    customerEmail: order.customer.email,
  };
}

function parseOrderRequest(body) {
  if (!body.currency || !body.customerEmail) throw new Error('currency and customerEmail are required');
  return {
    items: body.items,
    customerName: body.customer,
    currency: body.currency,
    customerEmail: body.customerEmail,
  };
}

module.exports = { serializeOrder, parseOrderRequest };
