const CHUNK = 16;

async function scoreAll(records, score) {
  const out = new Array(records.length);
  for (let i = 0; i < records.length; i += CHUNK) {
    const end = Math.min(i + CHUNK, records.length);
    for (let j = i; j < end; j++) out[j] = score(records[j]);
    if (end < records.length) await new Promise((resolve) => setImmediate(resolve));
  }
  return out;
}

module.exports = { scoreAll };
