function invoiceTotal(lines) {
  let subtotalCents = 0;
  let taxCents = 0;
  for (const line of lines) {
    const net = line.unitCents * line.qty;
    subtotalCents += net;
    taxCents += (net * line.taxPercent) / 100;
  }
  return { subtotalCents, taxCents, totalCents: subtotalCents + taxCents };
}

module.exports = { invoiceTotal };
