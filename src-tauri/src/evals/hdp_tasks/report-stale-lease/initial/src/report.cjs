async function saveReport(lock, store, clock, key, compute) {
  const lease = await lock.acquire(`report:${key}`);
  const value = await compute(key);
  await store.put(key, value);
  return true;
}

module.exports = { saveReport };
