function createQueue({ process, concurrency, maxPending, onError }) {
  const pending = [];
  let running = 0;
  let closed = false;
  let idle = [];

  function settleIdle() {
    if (!pending.length && running === 0) { for (const resolve of idle) resolve(); idle = []; }
  }
  function pump() {
    while (running < concurrency && pending.length) {
      const job = pending.shift();
      running += 1;
      (async () => process(job))().catch((error) => onError && onError(error, job)).finally(() => { running -= 1; pump(); settleIdle(); });
    }
  }

  async function submit(job) {
    if (closed) throw Object.assign(new Error('closed'), { code: 'CLOSED' });
    while (pending.length >= maxPending) await new Promise((r) => setTimeout(r, 1));
    pending.push(job);
    pump();
  }
  function close() {
    closed = true;
    return new Promise((resolve) => { idle.push(resolve); settleIdle(); });
  }
  return { submit, close };
}

module.exports = { createQueue };
