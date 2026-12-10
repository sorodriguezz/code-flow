function createPayments(gateway) {
  const seen = new Map();
  return {
    create(key, body) {
      const fingerprint = JSON.stringify([body.accountId, body.amount]);
      const known = seen.get(key);
      if (known) {
        if (known.fingerprint !== fingerprint) {
          return Promise.resolve({ status: 422, body: { error: 'key reused with a different request' } });
        }
        return known.result;
      }
      const result = (async () => {
        const paymentId = await gateway.charge(body);
        return { status: 201, body: { paymentId, amount: body.amount } };
      })();
      seen.set(key, { fingerprint, result });
      result.catch(() => {
        if (seen.get(key)?.result === result) seen.delete(key);
      });
      return result;
    },
  };
}

module.exports = { createPayments };
