async function processInBatches(items, size, fn) {
  const results = [];
  for (let start = 0; start < items.length; start += size) {
    const batch = items.slice(start, start + size);
    results.push(...(await Promise.all(batch.map((item, offset) => fn(item, start + offset)))));
  }
  return results;
}

module.exports = { processInBatches };
