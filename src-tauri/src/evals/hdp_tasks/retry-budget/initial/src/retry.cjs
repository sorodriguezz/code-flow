async function retry(call, clock, budget) {
  return call();
}
module.exports = { retry };
