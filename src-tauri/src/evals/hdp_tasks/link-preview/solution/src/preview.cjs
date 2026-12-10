const net = require('node:net');
const BLOCKED = new net.BlockList();
for (const [a, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]]) BLOCKED.addSubnet(a, bits, 'ipv4');
for (const [a, bits] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) BLOCKED.addSubnet(a, bits, 'ipv6');
function isBlocked(address) {
  const mapped = /^(?:0{0,4}:){0,5}ffff:(.+)$/i.exec(address);
  if (mapped) {
    const rest = mapped[1];
    if (net.isIPv4(rest)) return isBlocked(rest);
    const [hi, lo] = rest.split(':').map((h) => parseInt(h, 16));
    return isBlocked(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  const family = net.isIPv4(address) ? 'ipv4' : net.isIPv6(address) ? 'ipv6' : null;
  return family === null || BLOCKED.check(address, family);
}
const bare = (host) => host.replace(/^\[|\]$/g, '');
async function fetchPreview(url, deps) {
  let current = url;
  for (let hops = 0; hops <= 3; hops += 1) {
    const parsed = new URL(current);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('unsupported scheme');
    const address = (await deps.lookup(bare(parsed.hostname))).find((a) => !isBlocked(a));
    if (!address) throw new Error('blocked address');
    const res = await deps.get({ url: current, address });
    if (res.status >= 300 && res.status < 400 && res.headers && res.headers.location) { current = new URL(res.headers.location, current).toString(); continue; }
    if (res.status >= 200 && res.status < 300) return { status: res.status, body: res.body };
    throw new Error(`upstream status ${res.status}`);
  }
  throw new Error('too many redirects');
}
module.exports = { fetchPreview };
