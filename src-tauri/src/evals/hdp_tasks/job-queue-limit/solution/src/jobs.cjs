function createJobs(processJob) {
  const waiting = [];
  let running = 0;
  let closed = false;
  let onIdle = null;

  function pump() {
    while (running < 2 && waiting.length > 0) {
      const { job, resolve, reject } = waiting.shift();
      running += 1;
      Promise.resolve()
        .then(() => processJob(job))
        .then(resolve, reject)
        .finally(() => {
          running -= 1;
          pump();
          if (running === 0 && waiting.length === 0 && onIdle) onIdle();
        });
    }
  }

  return {
    submit(job) {
      if (closed) return Promise.reject(Object.assign(new Error('closed'), { code: 'CLOSED' }));
      if (waiting.length >= 5) return Promise.reject(Object.assign(new Error('queue full'), { code: 'QUEUE_FULL' }));
      return new Promise((resolve, reject) => {
        waiting.push({ job, resolve, reject });
        pump();
      });
    },
    close() {
      closed = true;
      if (running === 0 && waiting.length === 0) return Promise.resolve();
      return new Promise((resolve) => { onIdle = resolve; });
    },
  };
}

module.exports = { createJobs };
