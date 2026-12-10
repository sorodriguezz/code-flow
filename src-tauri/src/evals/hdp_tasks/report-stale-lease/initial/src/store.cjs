class MemoryStore {
  constructor() {
    this.values = new Map();
    this.newest = new Map();
    this.delay = null;
  }

  async put(key, value, token) {
    if (this.delay) await this.delay(key, value);
    if (token !== undefined) {
      if (token < (this.newest.get(key) ?? 0)) throw Object.assign(new Error('stale token'), { code: 'STALE' });
      this.newest.set(key, token);
    }
    this.values.set(key, value);
  }

  get(key) {
    return this.values.get(key);
  }
}

module.exports = { MemoryStore };
