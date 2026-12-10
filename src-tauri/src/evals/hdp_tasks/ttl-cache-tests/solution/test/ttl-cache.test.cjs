const assert = require('node:assert/strict');

module.exports = async function suite(createCache) {
  let t = 5000;
  const make = () => createCache({ ttlMs: 100, now: () => t });

  let cache = make();
  cache.set('a', 1);
  assert.equal(cache.get('a'), 1);
  assert.equal(cache.get('missing'), undefined);

  t = 5000; cache = make(); cache.set('a', 1);
  t = 5099; assert.equal(cache.get('a'), 1, 'live just before ttl');
  t = 5100; assert.equal(cache.get('a'), undefined, 'gone exactly at ttl');
  t = 9000; assert.equal(cache.get('a'), undefined);

  t = 0; cache = make(); cache.set('a', 1);
  t = 60; assert.equal(cache.get('a'), 1);
  t = 100; assert.equal(cache.get('a'), undefined, 'a read must not extend the life');

  t = 0; cache = make(); cache.set('a', 1);
  t = 80; cache.set('a', 2);
  t = 150; assert.equal(cache.get('a'), 2, 'a rewrite restarts the life');
  t = 180; assert.equal(cache.get('a'), undefined);

  t = 0; cache = make(); cache.set('a', 1);
  t = 50; cache.set('b', 2);
  assert.equal(cache.size(), 2);
  t = 100; assert.equal(cache.size(), 1, 'size ignores expired entries');
  t = 150; assert.equal(cache.size(), 0);
};
