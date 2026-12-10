function createPayments(gateway) {
  const done = new Map();
  return {
    async create(key, body) {
      if (done.has(key)) return done.get(key);
      const paymentId = await gateway.charge(body);
      const response = { status: 201, body: { paymentId, amount: body.amount } };
      done.set(key, response);
      return response;
    },
  };
}

module.exports = { createPayments };
