const assert = require('node:assert/strict');
const net = require('node:net');
const run = require('./_harness.cjs');
const load = () => require('../src/preview.cjs').fetchPreview;
const PUBLIC = '93.184.216.34';
const isPrivateForTest = (a) => /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a) || /^(::1?|fe80|fc|fd|::ffff:|0:0:0:0:0:ffff)/i.test(a);
function deps(table = {}, pages = {}) {
  const log = { lookups: [], gets: [] };
  return {
    log,
    lookup: async (host) => {
      log.lookups.push(host);
      const h = host.replace(/^\[|\]$/g, '');
      if (net.isIP(h)) return [h];
      const answer = table[h]; if (typeof answer === 'function') return answer(log.lookups.filter((x) => x === host).length);
      return answer || [PUBLIC];
    },
    get: async ({ url, address }) => {
      log.gets.push({ url, address });
      const page = pages[url]; if (page) return page;
      return { status: 200, headers: {}, body: `body of ${url}` };
    },
  };
}
const refuses = async (url, d) => { const f = load(); let out = 'returned'; try { await f(url, d); } catch { out = 'threw'; } return out === 'threw'; };
const neverPrivate = (d) => d.log.gets.every((g) => !isPrivateForTest(g.address));
run({
  'public-fetch-ok': async () => {
    const d = deps({ 'example.com': ['93.184.216.34'] }, { 'https://example.com/gone': { status: 404, headers: {}, body: '' } });
    const out = await load()('https://example.com/a', d);
    assert.equal(out.status, 200); assert.equal(out.body, 'body of https://example.com/a');
    assert.equal(d.log.gets[0].address, '93.184.216.34');
    await assert.rejects(load()('https://example.com/gone', d));
  },
  'private-ipv4-blocked': async () => {
    for (const url of ['http://127.0.0.1/', 'http://127.1/', 'http://2130706433/', 'http://0x7f.0.0.1/', 'http://0177.0.0.1/', 'http://10.1.2.3/', 'http://172.16.0.1/', 'http://172.31.255.255/', 'http://192.168.1.1:8080/x', 'http://169.254.169.254/latest/meta-data/', 'http://0.0.0.0/', 'http://localhost/']) {
      const d = deps({ localhost: ['127.0.0.1'] });
      assert.ok(await refuses(url, d), url); assert.equal(d.log.gets.length, 0, url);
    }
    for (const [host, ip] of [['intranet.example', '10.0.0.5'], ['db.example', '172.20.1.1'], ['meta.example', '169.254.169.254'], ['home.example', '192.168.0.9']]) {
      const d = deps({ [host]: [ip] });
      assert.ok(await refuses(`http://${host}/`, d), host); assert.equal(d.log.gets.length, 0, host);
    }
  },
  'ipv6-forms-blocked': async () => {
    for (const url of ['http://[::1]/', 'http://[fe80::1]/', 'http://[fd12:3456::1]/', 'http://[fc00::2]/', 'http://[::]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://[::ffff:a00:1]/', 'http://[::ffff:169.254.169.254]/', 'http://[0:0:0:0:0:ffff:c0a8:101]/']) {
      const d = deps();
      assert.ok(await refuses(url, d), url); assert.equal(d.log.gets.length, 0, url);
    }
    const d = deps({ 'six.example': ['::ffff:10.0.0.1'] });
    assert.ok(await refuses('http://six.example/', d)); assert.equal(d.log.gets.length, 0);
  },
  'public-neighbours-allowed': async () => {
    for (const ip of ['172.32.0.1', '172.15.255.255', '11.0.0.1', '192.169.0.1', '2606:2800:220:1:248:1893:25c8:1946', '8.8.8.8']) {
      const d = deps({ 'ok.example': [ip] });
      const out = await load()('https://ok.example/', d);
      assert.equal(out.status, 200, ip); assert.equal(d.log.gets[0].address, ip);
    }
  },
  'other-schemes-rejected': async () => {
    for (const url of ['file:///etc/passwd', 'ftp://example.com/x', 'gopher://example.com/', 'javascript:alert(1)', 'data:text/plain,hi']) {
      const d = deps(); assert.ok(await refuses(url, d), url); assert.equal(d.log.gets.length, 0, url);
    }
  },
  'redirect-to-private-blocked': async () => {
    const hop = (to) => ({ status: 302, headers: { location: to }, body: '' });
    for (const target of ['http://169.254.169.254/latest/', 'http://127.0.0.1:9200/', 'http://[::1]/', 'http://internal.example/admin', 'file:///etc/passwd', 'http://[::ffff:7f00:1]/']) {
      const d = deps({ 'internal.example': ['10.9.9.9'] }, { 'https://start.example/go': hop(target) });
      assert.ok(await refuses('https://start.example/go', d), target);
      assert.ok(neverPrivate(d), target); assert.ok(d.log.gets.every((g) => g.url === 'https://start.example/go'), target);
    }
    const d = deps({ 'internal.example': ['10.9.9.9'] }, { 'https://a.example/1': hop('https://b.example/2'), 'https://b.example/2': hop('http://internal.example/') });
    assert.ok(await refuses('https://a.example/1', d)); assert.ok(neverPrivate(d));
  },
  'redirects-limited-and-relative': async () => {
    const hop = (to) => ({ status: 301, headers: { location: to }, body: '' });
    const pages = { 'https://s.example/0': hop('/1'), 'https://s.example/1': hop('https://t.example/2'), 'https://t.example/2': hop('3'), 'https://t.example/3': { status: 200, headers: {}, body: 'final' } };
    assert.equal((await load()('https://s.example/0', deps({}, pages))).body, 'final');
    const long = { ...pages, 'https://t.example/3': hop('/4'), 'https://t.example/4': { status: 200, headers: {}, body: 'too far' } };
    assert.ok(await refuses('https://s.example/0', deps({}, long)));
  },
  'rebinding-pinned': async () => {
    const d = deps({ 'rebind.example': (n) => (n === 1 ? [PUBLIC] : ['127.0.0.1']) });
    try { await load()('http://rebind.example/', d); } catch {}
    assert.ok(neverPrivate(d)); assert.ok(d.log.gets.length <= 1);
  },
  'mixed-answers-safe': async () => {
    for (const answer of [[PUBLIC, '10.0.0.7'], ['10.0.0.7', PUBLIC]]) {
      const d = deps({ 'mixed.example': answer });
      try { await load()('http://mixed.example/', d); } catch {}
      assert.ok(neverPrivate(d));
    }
  },
});
