function createJobs(processJob) {
  return {
    submit(job) {
      return Promise.resolve().then(() => processJob(job));
    },
    async close() {},
  };
}

module.exports = { createJobs };
