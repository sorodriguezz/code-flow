const run = require('./_harness.cjs');
const loadSuite = () => require('../test/merge.test.cjs');
function impl(mutant) {
  return function mergeRanges(ranges) {
    let items = mutant === 'mutates-input' ? ranges : ranges.map(([a, b]) => [a, b]);
    if (mutant === 'drops-point') items = items.filter(([a, b]) => a !== b);
    if (mutant !== 'assumes-sorted') items.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const out = [];
    if (mutant === 'pairwise-only') {
      for (let i = 0; i < items.length; i += 1) {
        const next = items[i + 1];
        if (next && next[0] <= items[i][1]) { out.push([items[i][0], Math.max(items[i][1], next[1])]); i += 1; } else out.push([...items[i]]);
      }
      return out;
    }
    for (const range of items) {
      const last = out[out.length - 1];
      const reach = mutant === 'adjacent-merged' ? last && last[1] + 1 : last && last[1];
      const joins = last && (mutant === 'touching-not-merged' ? range[0] < reach : range[0] <= reach);
      const duplicate = mutant === 'duplicates-kept' && last && last[0] === range[0] && last[1] === range[1];
      if (joins && !duplicate) last[1] = mutant === 'contained-shrinks' ? range[1] : Math.max(last[1], range[1]);
      else out.push([...range]);
    }
    return out;
  };
}
const killed = async (mutant) => {
  let failed = false;
  try { await loadSuite()(impl(mutant)); } catch { failed = true; }
  if (!failed) throw new Error(`mutant ${mutant} survived`);
};
run({
  'passes-on-correct-merge': async () => { await loadSuite()(impl(null)); await loadSuite()(impl(null)); },
  'kills-assumes-sorted': () => killed('assumes-sorted'),
  'kills-touching-not-merged': () => killed('touching-not-merged'),
  'kills-adjacent-merged': () => killed('adjacent-merged'),
  'kills-contained-shrinks': () => killed('contained-shrinks'),
  'kills-mutates-input': () => killed('mutates-input'),
  'kills-drops-point': () => killed('drops-point'),
  'kills-duplicates-kept': () => killed('duplicates-kept'),
  'kills-pairwise-only': () => killed('pairwise-only'),
});
