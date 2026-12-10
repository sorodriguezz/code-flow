function createQueue({ process, concurrency, maxPending, onError }) {
  const pending = [];
  const waiters = [];
  let running = 0;
  let closed = false;
  let idle = [];
  const closedError = () => Object.assign(new Error('queue closed'), { code: 'CLOSED' });

  function settleIdle() {
    if (!pending.length && running === 0) { for (const resolve of idle) resolve(); idle = []; }
  }
  function admit() {
    while (waiters.length && pending.length < maxPending) {
      const waiter = waiters.shift();
      pending.push(waiter.job);
      waiter.resolve();
    }
  }
  function pump() {
    while (running < concurrency && pending.length) {
      const job = pending.shift();
      running += 1;
      admit();
      (async () => process(job))().catch((error) => onError && onError(error, job)).finally(() => { running -= 1; pump(); settleIdle(); });
    }
  }

  function submit(job) {
    if (closed) return Promise.reject(closedError());
    if (pending.length < maxPending && waiters.length === 0) {
      pending.push(job);
      pump();
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => waiters.push({ job, resolve, reject }));
  }
  function close() {
    closed = true;
    for (const waiter of waiters.splice(0)) waiter.reject(closedError());
    return new Promise((resolve) => { idle.push(resolve); settleIdle(); });
  }
  return { submit, close };
}

module.exports = { createQueue };
