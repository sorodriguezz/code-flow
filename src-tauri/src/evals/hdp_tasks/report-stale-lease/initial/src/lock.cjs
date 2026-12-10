class LeaseLock {
  constructor(clock, ttlMs) {
    this.clock = clock;
    this.ttlMs = ttlMs;
    this.counter = 0;
  }

  async acquire(name) {
    this.counter += 1;
    return { name, token: this.counter, expiresAt: this.clock.now() + this.ttlMs };
  }
}

module.exports = { LeaseLock };
