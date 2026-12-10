async function scoreAll(records, score) {
  return records.map((record) => score(record));
}

module.exports = { scoreAll };
