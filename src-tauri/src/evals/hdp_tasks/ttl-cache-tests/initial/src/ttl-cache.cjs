// createCache({ ttlMs, now = Date.now }) -> { set(key, value), get(key), size() }
function createCache({ ttlMs, now = Date.now }) {
  const entries = new Map();
  const live = (entry) => now() < entry.at + ttlMs;
  return {
    set(key, value) { entries.set(key, { value, at: now() }); },
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (!live(entry)) { entries.delete(key); return undefined; }
      return entry.value;
    },
    size() {
      for (const [key, entry] of entries) if (!live(entry)) entries.delete(key);
      return entries.size;
    },
  };
}
module.exports = { createCache };
