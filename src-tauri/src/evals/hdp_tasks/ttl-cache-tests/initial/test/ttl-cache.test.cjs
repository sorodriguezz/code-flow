const assert = require('node:assert/strict');

module.exports = async function suite(createCache) {
  const cache = createCache({ ttlMs: 100, now: () => 0 });
  cache.set('a', 1);
  assert.equal(cache.get('a'), 1);
};
