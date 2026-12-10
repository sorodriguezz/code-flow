async function retry(call, clock, budget) {
  const start = clock.now();
  const waits = [2, 4];
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (clock.now() - start >= budget) break;
    try {
      return await call();
    } catch (error) {
      if (error.status !== 503) throw error;
      last = error;
      const wait = waits[attempt];
      if (wait === undefined || clock.now() - start + wait >= budget) break;
      await clock.sleep(wait);
    }
  }
  throw last;
}
module.exports = { retry };
