function createHandler(loadProfile) {
  const inflight = new Map();
  const load = (id) => {
    let promise = inflight.get(id);
    if (!promise) {
      promise = Promise.resolve().then(() => loadProfile(id));
      inflight.set(id, promise);
      promise.catch(() => { if (inflight.get(id) === promise) inflight.delete(id); });
    }
    return promise;
  };
  return async (req, res) => {
    const match = /^\/profile\/([^/?]+)$/.exec(req.url.split('?')[0]);
    if (req.method !== 'GET' || !match) {
      res.statusCode = 404;
      return res.end('not found');
    }
    try {
      const profile = await load(decodeURIComponent(match[1]));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(profile));
    } catch {
      res.statusCode = 500;
      res.end('error');
    }
  };
}

module.exports = { createHandler };
