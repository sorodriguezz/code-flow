const assert = require('node:assert/strict');

module.exports = async function suite(mergeRanges) {
  assert.deepEqual(mergeRanges([]), []);
  assert.deepEqual(mergeRanges([[1, 2]]), [[1, 2]]);
  assert.deepEqual(mergeRanges([[1, 3], [2, 6], [8, 10]]), [[1, 6], [8, 10]]);
  assert.deepEqual(mergeRanges([[8, 10], [1, 3], [2, 6]]), [[1, 6], [8, 10]], 'unsorted input');
  assert.deepEqual(mergeRanges([[1, 3], [3, 5]]), [[1, 5]], 'ranges sharing an endpoint merge');
  assert.deepEqual(mergeRanges([[1, 3], [4, 5]]), [[1, 3], [4, 5]], 'adjacent integers stay apart');
  const input = [[5, 6], [1, 2]];
  mergeRanges(input);
  assert.deepEqual(input, [[5, 6], [1, 2]], 'input is not modified');
};
