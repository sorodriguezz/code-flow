function createProfileCache(fetchProfile) {
  const cache = new Map();
  return {
    get(id) {
      if (cache.has(id)) return cache.get(id);
      const pending = (async () => fetchProfile(id))();
      cache.set(id, pending);
      pending.catch(() => {
        if (cache.get(id) === pending) cache.delete(id);
      });
      return pending;
    },
  };
}

module.exports = { createProfileCache };
