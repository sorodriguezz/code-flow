async function retry(call, clock, budget) {
  const waits = [2, 4];
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      return await call();
    } catch (error) {
      if (error.status !== 503) throw error;
      last = error;
      if (i < 2) await clock.sleep(waits[i]);
    }
  }
  throw last;
}
module.exports = { retry };
