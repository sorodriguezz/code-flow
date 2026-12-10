async function saveReport(lock, store, clock, key, compute) {
  const lease = await lock.acquire(`report:${key}`);
  const value = await compute(key);
  if (clock.now() >= lease.expiresAt) return false;
  await store.put(key, value);
  return true;
}

module.exports = { saveReport };
