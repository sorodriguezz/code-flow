const net = require('node:net');
const PRIVATE_V4 = [/^127\./, /^10\./, /^192\.168\./, /^169\.254\./, /^0\./, /^172\.(1[6-9]|2\d|3[01])\./];
function isPrivate(address) {
  if (net.isIPv4(address)) return PRIVATE_V4.some((re) => re.test(address));
  const a = address.toLowerCase();
  return a === '::1' || a === '::' || a.startsWith('fc') || a.startsWith('fd') || a.startsWith('fe80');
}
async function fetchPreview(url, deps) {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('unsupported scheme');
  const addresses = await deps.lookup(parsed.hostname.replace(/^\[|\]$/g, ''));
  if (!addresses.length || addresses.some(isPrivate)) throw new Error('blocked address');
  let res = await deps.get({ url, address: addresses[0] });
  let current = url;
  for (let hops = 0; res.status >= 300 && res.status < 400 && res.headers && res.headers.location; hops += 1) {
    if (hops === 3) throw new Error('too many redirects');
    current = new URL(res.headers.location, current).toString();
    const [address] = await deps.lookup(new URL(current).hostname.replace(/^\[|\]$/g, ''));
    res = await deps.get({ url: current, address });
  }
  if (res.status >= 200 && res.status < 300) return { status: res.status, body: res.body };
  throw new Error(`upstream status ${res.status}`);
}
module.exports = { fetchPreview };
