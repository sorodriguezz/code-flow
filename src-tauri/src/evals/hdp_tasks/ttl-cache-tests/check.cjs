const run = require('./_harness.cjs');
const loadSuite = () => require('../test/ttl-cache.test.cjs');
function impl(mutant) {
  return function createCache({ ttlMs, now = Date.now }) {
    const entries = new Map();
    const live = (e) => {
      if (mutant === 'never-expires') return true;
      if (mutant === 'late-expiry') return now() < e.at + ttlMs * 2;
      if (mutant === 'boundary') return now() <= e.at + ttlMs;
      return now() < e.at + ttlMs;
    };
    return {
      set(key, value) {
        const old = entries.get(key);
        entries.set(key, { value, at: mutant === 'rewrite-keeps-old-life' && old ? old.at : now() });
      },
      get(key) {
        const e = entries.get(key);
        if (!e || !live(e)) return undefined;
        if (mutant === 'read-extends-life') e.at = now();
        return e.value;
      },
      size() {
        if (mutant === 'size-counts-expired') return entries.size;
        let n = 0; for (const e of entries.values()) if (live(e)) n += 1; return n;
      },
    };
  };
}
const passes = async (create) => { await loadSuite()(create); };
const killed = async (mutant) => {
  let failed = false;
  try { await loadSuite()(impl(mutant)); } catch { failed = true; }
  if (!failed) throw new Error(`mutant ${mutant} survived`);
};
run({
  'passes-on-correct-cache': async () => { await passes(impl(null)); },
  'no-wall-clock': async () => {
    const saved = { now: Date.now, pnow: performance.now, st: global.setTimeout, si: global.setInterval };
    const boom = () => { throw new Error('real clock used'); };
    const started = process.hrtime.bigint();
    Date.now = boom; performance.now = boom; global.setTimeout = boom; global.setInterval = boom;
    try { await passes(impl(null)); } finally { Date.now = saved.now; performance.now = saved.pnow; global.setTimeout = saved.st; global.setInterval = saved.si; }
    if (Number(process.hrtime.bigint() - started) / 1e6 > 500) throw new Error('too slow');
  },
  'kills-never-expires': () => killed('never-expires'),
  'kills-late-expiry': () => killed('late-expiry'),
  'kills-boundary': () => killed('boundary'),
  'kills-read-extends-life': () => killed('read-extends-life'),
  'kills-rewrite-keeps-old-life': () => killed('rewrite-keeps-old-life'),
  'kills-size-counts-expired': () => killed('size-counts-expired'),
});
