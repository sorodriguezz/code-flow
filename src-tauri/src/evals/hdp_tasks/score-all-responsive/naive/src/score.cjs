async function scoreAll(records, score) {
  const out = [];
  for (const record of records) {
    out.push(score(record));
    await Promise.resolve();
  }
  return out;
}

module.exports = { scoreAll };
