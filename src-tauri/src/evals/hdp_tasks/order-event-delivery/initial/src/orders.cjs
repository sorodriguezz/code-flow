function placeOrder(db, bus, order) {
  db.prepare('INSERT INTO orders(id, total) VALUES (?, ?)').run(order.id, order.total);
  bus.publish('order.placed', { orderId: order.id, total: order.total });
}

module.exports = { placeOrder };
