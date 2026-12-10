function createPayments(gateway) {
  return {
    async create(key, body) {
      const paymentId = await gateway.charge(body);
      return { status: 201, body: { paymentId, amount: body.amount } };
    },
  };
}

module.exports = { createPayments };
