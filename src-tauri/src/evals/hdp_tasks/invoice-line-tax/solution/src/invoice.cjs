function invoiceTotal(lines) {
  let subtotalCents = 0;
  let taxCents = 0;
  for (const line of lines) {
    const net = line.unitCents * line.qty;
    subtotalCents += net;
    taxCents += Math.floor((net * line.taxPercent + 50) / 100);
  }
  return { subtotalCents, taxCents, totalCents: subtotalCents + taxCents };
}

module.exports = { invoiceTotal };
