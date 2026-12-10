const assert = require('node:assert/strict');

function prng(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
}
// Every point of the line (halves included) is covered by the input iff it is covered by the output.
const covered = (ranges, x) => ranges.some(([a, b]) => a <= x && x <= b);

module.exports = async function suite(mergeRanges) {
  assert.deepEqual(mergeRanges([]), []);
  const random = prng(12345);
  for (let round = 0; round < 300; round += 1) {
    const n = Math.floor(random() * 9);
    const input = Array.from({ length: n }, () => { const a = Math.floor(random() * 20); return [a, a + Math.floor(random() * 6)]; });
    const snapshot = JSON.stringify(input);
    const out = mergeRanges(input);
    assert.equal(JSON.stringify(input), snapshot, 'input is not modified');
    for (const [a, b] of out) assert.ok(a <= b);
    for (let i = 1; i < out.length; i += 1) assert.ok(out[i - 1][1] < out[i][0], `sorted and strictly disjoint: ${snapshot} -> ${JSON.stringify(out)}`);
    for (let x = -1; x <= 26; x += 0.5) assert.equal(covered(out, x), covered(input, x), `coverage at ${x}: ${snapshot} -> ${JSON.stringify(out)}`);
    assert.deepEqual(mergeRanges(out), out, 'idempotent');
    assert.deepEqual(mergeRanges([...input].reverse()), out, 'order of input does not matter');
  }
};
