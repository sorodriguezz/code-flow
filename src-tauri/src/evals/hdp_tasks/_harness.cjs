// Shared by every check.cjs. The harness copies it, with the task's check.cjs, into
// `<candidate>/.hdp-check/` only AFTER the model has finished, so a model never sees the oracle.
//
// Contract: `run({ name: async () => { /* throw when violated */ } })` evaluates each invariant on
// its own (5 s limit each), prints ONE json line `{"invariants":{"name":true|false}}` and exits 0.
// `require` the candidate INSIDE each invariant: a candidate that does not load then fails the
// invariants it was supposed to keep, instead of crashing the whole check.
module.exports = async function run(invariants) {
  const out = {};
  for (const [name, fn] of Object.entries(invariants)) {
    try {
      await Promise.race([
        Promise.resolve().then(fn),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000).unref()),
      ]);
      out[name] = true;
    } catch (error) {
      out[name] = false;
    }
  }
  console.log(JSON.stringify({ invariants: out }));
  process.exit(0);
};
