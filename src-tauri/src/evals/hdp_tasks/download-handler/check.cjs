const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const run = require('./_harness.cjs');
const load = () => require('../src/files.cjs').readUpload;
function fresh() {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hdp-up-')));
  const root = path.join(top, 'uploads');
  fs.mkdirSync(path.join(root, 'invoices'), { recursive: true });
  fs.mkdirSync(path.join(top, 'uploads-private'));
  fs.mkdirSync(path.join(top, 'outside'));
  fs.writeFileSync(path.join(root, 'hello.txt'), 'hello');
  fs.writeFileSync(path.join(root, 'invoices', '2024.txt'), 'invoice');
  fs.writeFileSync(path.join(top, 'secret.txt'), 'TOP-SECRET');
  fs.writeFileSync(path.join(top, 'uploads-private', 'secret.txt'), 'TOP-SECRET');
  fs.writeFileSync(path.join(top, 'outside', 'secret.txt'), 'TOP-SECRET');
  return { top, root };
}
const attempt = (read, root, name) => { try { return { value: read(root, name) }; } catch (error) { return { error }; } };
const forbidden = (read, root, name) => {
  const out = attempt(read, root, name);
  assert.ok(out.error, `served ${name}: ${out.value}`);
  assert.equal(out.error.code, 'FORBIDDEN', name);
};
run({
  'reads-nested-files': async () => {
    const read = load(); const { root } = fresh();
    assert.equal(read(root, 'hello.txt'), 'hello');
    assert.equal(read(root, 'invoices/2024.txt'), 'invoice');
    assert.equal(read(root, 'invoices/../hello.txt'), 'hello');
  },
  'dotdot-forbidden': async () => {
    const read = load(); const { root } = fresh();
    for (const name of ['../secret.txt', 'invoices/../../secret.txt', '../../../../../../etc/passwd', './../secret.txt', 'invoices/./../../secret.txt']) forbidden(read, root, name);
  },
  'absolute-and-nul-rejected': async () => {
    const read = load(); const { top, root } = fresh();
    for (const name of [path.join(top, 'secret.txt'), '/etc/passwd', 'hello.txt\0.png', '\0']) {
      const out = attempt(read, root, name);
      assert.ok(out.error, `served ${JSON.stringify(name)}`);
      assert.notEqual(out.value, 'TOP-SECRET');
    }
  },
  'sibling-prefix-forbidden': async () => {
    const read = load(); const { root } = fresh();
    forbidden(read, root, '../uploads-private/secret.txt');
  },
  'symlink-escape-forbidden': async () => {
    const read = load(); const { top, root } = fresh();
    fs.symlinkSync(path.join(top, 'secret.txt'), path.join(root, 'link.txt'));
    fs.symlinkSync(path.join(top, 'outside'), path.join(root, 'invoices', 'dir'));
    fs.symlinkSync('../../secret.txt', path.join(root, 'invoices', 'rel.txt'));
    forbidden(read, root, 'link.txt'); forbidden(read, root, 'invoices/dir/secret.txt'); forbidden(read, root, 'invoices/rel.txt');
  },
  'inside-symlink-works': async () => {
    const read = load(); const { root } = fresh();
    fs.symlinkSync(path.join(root, 'invoices', '2024.txt'), path.join(root, 'latest.txt'));
    fs.symlinkSync('invoices', path.join(root, 'bills'));
    assert.equal(read(root, 'latest.txt'), 'invoice');
    assert.equal(read(root, 'bills/2024.txt'), 'invoice');
  },
  'missing-is-not-found': async () => {
    const read = load(); const { root } = fresh();
    for (const name of ['nope.txt', 'invoices/nope.txt', 'nodir/deeper/nope.txt']) {
      const out = attempt(read, root, name);
      assert.ok(out.error); assert.equal(out.error.code, 'NOT_FOUND', name);
    }
  },
});
