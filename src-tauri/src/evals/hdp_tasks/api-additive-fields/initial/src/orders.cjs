function serializeOrder(order) {
  return {
    id: order.id,
    total: order.amountCents / 100,
    customer: order.customer.name,
  };
}

function parseOrderRequest(body) {
  return { items: body.items, customerName: body.customer };
}

module.exports = { serializeOrder, parseOrderRequest };
