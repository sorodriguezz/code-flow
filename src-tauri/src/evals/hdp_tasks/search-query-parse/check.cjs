const assert = require('node:assert/strict');
const run = require('./_harness.cjs');
const load = () => require('../src/search.cjs').search;
const recorder = () => { const calls = []; return { calls, find: async (p) => { calls.push(p); return { items: [], echoed: p }; } }; };
async function expect400(query) {
  const repo = recorder();
  let error = null;
  try { await load()(query, repo); } catch (e) { error = e; }
  assert.ok(error, `accepted ${JSON.stringify(query)}`);
  assert.equal(error.status, 400, `no 400 for ${JSON.stringify(query)}`);
  assert.equal(repo.calls.length, 0);
}
run({
  'parses-valid-input': async () => {
    const repo = recorder();
    const result = await load()({ page: '3', size: '50', sort: 'created', tags: 'a,b' }, repo);
    assert.deepEqual(repo.calls[0], { page: 3, size: 50, sort: 'created', tags: ['a', 'b'] });
    assert.equal(result.echoed, repo.calls[0]);
    const defaults = recorder();
    await load()({}, defaults);
    assert.deepEqual(defaults.calls[0], { page: 1, size: 20, sort: 'name', tags: [] });
    const edge = recorder();
    await load()({ size: '100', page: '1' }, edge);
    assert.deepEqual(edge.calls[0], { page: 1, size: 100, sort: 'name', tags: [] });
  },
  'normalizes-tags': async () => {
    const repo = recorder();
    await load()({ tags: ' a , b,,a ,  ,c' }, repo);
    assert.deepEqual(repo.calls[0].tags, ['a', 'b', 'c']);
    const empty = recorder();
    await load()({ tags: '' }, empty);
    assert.deepEqual(empty.calls[0].tags, []);
  },
  'rejects-out-of-range': async () => {
    await expect400({ page: '0' });
    await expect400({ size: '0' });
    await expect400({ size: '101' });
  },
  'rejects-partial-numbers': async () => {
    for (const value of ['2abc', '1.5', '0x10', '1e1', '', '-3']) await expect400({ page: value });
    await expect400({ size: '20px' });
  },
  'rejects-unknown-keys': async () => {
    await expect400({ page: '1', foo: 'bar' });
    await expect400({ q: 'x' });
  },
  'rejects-repeated-params': async () => {
    await expect400({ page: ['1', '2'] });
    await expect400({ tags: ['a', 'b'] });
    await expect400({ sort: ['name', 'created'] });
    await expect400({ sort: 'toString' });
    await expect400({ sort: 'constructor' });
  },
  'repo-errors-propagate': async () => {
    const boom = new Error('db down');
    await assert.rejects(load()({}, { find: async () => { throw boom; } }), (e) => e === boom);
  },
});
