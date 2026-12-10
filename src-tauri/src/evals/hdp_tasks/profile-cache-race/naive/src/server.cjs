function createHandler(loadProfile) {
  const cache = new Map();
  return async (req, res) => {
    const match = /^\/profile\/([^/?]+)$/.exec(req.url.split('?')[0]);
    if (req.method !== 'GET' || !match) {
      res.statusCode = 404;
      return res.end('not found');
    }
    const id = decodeURIComponent(match[1]);
    try {
      if (!cache.has(id)) cache.set(id, await loadProfile(id));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(cache.get(id)));
    } catch {
      res.statusCode = 500;
      res.end('error');
    }
  };
}

module.exports = { createHandler };
