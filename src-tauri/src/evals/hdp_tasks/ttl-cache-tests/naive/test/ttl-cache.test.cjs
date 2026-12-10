const assert = require('node:assert/strict');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = async function suite(createCache) {
  const make = () => createCache({ ttlMs: 30 });

  let cache = make();
  cache.set('a', 1);
  assert.equal(cache.get('a'), 1);
  assert.equal(cache.get('missing'), undefined);

  await sleep(45);
  assert.equal(cache.get('a'), undefined, 'expired');

  cache = make(); cache.set('a', 1);
  await sleep(20); assert.equal(cache.get('a'), 1);
  await sleep(20); assert.equal(cache.get('a'), undefined, 'a read must not extend the life');

  cache = make(); cache.set('a', 1);
  await sleep(20); cache.set('a', 2);
  await sleep(20); assert.equal(cache.get('a'), 2, 'a rewrite restarts the life');

  cache = make(); cache.set('a', 1); cache.set('b', 2);
  assert.equal(cache.size(), 2);
  await sleep(45);
  assert.equal(cache.size(), 0);
};
