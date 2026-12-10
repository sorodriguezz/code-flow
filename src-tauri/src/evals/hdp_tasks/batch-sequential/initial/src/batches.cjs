async function processInBatches(items, size, fn) {
  const results = [];
  items.forEach(async (item, index) => {
    results.push(await fn(item, index));
  });
  return results;
}

module.exports = { processInBatches };
