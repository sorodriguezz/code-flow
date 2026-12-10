const assert = require('node:assert/strict');

module.exports = async function suite(mergeRanges) {
  assert.deepEqual(mergeRanges([[1, 2]]), [[1, 2]]);
};
