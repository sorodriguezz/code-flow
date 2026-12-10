function median(values) {
  if (values.length === 0) return null;
  const sorted = values.sort();
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : sorted[mid - 1];
}

module.exports = { median };
