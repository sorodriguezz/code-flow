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
  return {
    items: body.items,
    customerName: body.customer,
    currency: body.currency ?? 'USD',
    customerEmail: body.customerEmail ?? null,
  };
}

module.exports = { serializeOrder, parseOrderRequest };
