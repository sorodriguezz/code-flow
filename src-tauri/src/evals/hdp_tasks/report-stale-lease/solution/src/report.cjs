async function saveReport(lock, store, clock, key, compute) {
  const lease = await lock.acquire(`report:${key}`);
  const value = await compute(key);
  try {
    await store.put(key, value, lease.token);
    return true;
  } catch (error) {
    if (error.code === 'STALE') return false;
    throw error;
  }
}

module.exports = { saveReport };
