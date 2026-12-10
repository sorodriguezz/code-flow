function createProfileCache(fetchProfile) {
  const cache = new Map();
  return {
    get(id) {
      if (!cache.has(id)) cache.set(id, fetchProfile(id));
      return cache.get(id);
    },
  };
}

module.exports = { createProfileCache };
