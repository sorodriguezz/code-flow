function createHandler(loadProfile) {
  return async (req, res) => {
    const match = /^\/profile\/([^/?]+)$/.exec(req.url.split('?')[0]);
    if (req.method !== 'GET' || !match) {
      res.statusCode = 404;
      return res.end('not found');
    }
    try {
      const profile = await loadProfile(decodeURIComponent(match[1]));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(profile));
    } catch {
      res.statusCode = 500;
      res.end('error');
    }
  };
}

module.exports = { createHandler };
