// deps.lookup(hostname) -> Promise<string[]>   addresses the name resolves to
// deps.get({ url, address }) -> Promise<{ status, headers, body }>   connects to `address`, requests `url`
async function fetchPreview(url, deps) {
  const [address] = await deps.lookup(new URL(url).hostname);
  const res = await deps.get({ url, address });
  if (res.status >= 200 && res.status < 300) return { status: res.status, body: res.body };
  throw new Error(`upstream status ${res.status}`);
}
module.exports = { fetchPreview };
