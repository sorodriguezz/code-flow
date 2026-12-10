function createProfileCache(fetchProfile) {
  const cache = new Map();
  return {
    async get(id) {
      if (cache.has(id)) return cache.get(id);
      const profile = await fetchProfile(id);
      cache.set(id, profile);
      return profile;
    },
  };
}

module.exports = { createProfileCache };
