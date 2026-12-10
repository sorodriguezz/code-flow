const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const run = require('./_harness.cjs');
const load = () => require('../src/docs.cjs').updateDoc;
const tick = () => new Promise((resolve) => setImmediate(resolve));
function fresh() {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE docs (id TEXT PRIMARY KEY, body TEXT NOT NULL, version INTEGER NOT NULL); INSERT INTO docs VALUES ('d1', 'x', 1)");
  const foreignWrite = () => db.prepare("UPDATE docs SET body = body || '!', version = version + 1 WHERE id = 'd1'").run();
  const row = () => db.prepare("SELECT body, version FROM docs WHERE id = 'd1'").get();
  return { db, foreignWrite, row };
}
run({
  'single-edit-applies': async () => {
    const updateDoc = load(); const { db, row } = fresh();
    const result = await updateDoc(db, 'd1', async (body) => `${body}+`);
    assert.deepEqual(result, { id: 'd1', body: 'x+', version: 2 });
    assert.deepEqual({ ...row() }, { body: 'x+', version: 2 });
  },
  'concurrent-edits-both-applied': async () => {
    const updateDoc = load(); const { db, row } = fresh();
    const slow = (suffix) => async (body) => { await tick(); return body + suffix; };
    await Promise.all([updateDoc(db, 'd1', slow('a')), updateDoc(db, 'd1', slow('b'))]);
    const { body, version } = row();
    assert.equal(body.length, 3); assert.ok(body.includes('a') && body.includes('b')); assert.equal(version, 3);
  },
  'foreign-write-not-clobbered': async () => {
    const updateDoc = load(); const { db, foreignWrite, row } = fresh(); const seen = [];
    const result = await updateDoc(db, 'd1', async (body) => { seen.push(body); if (seen.length === 1) foreignWrite(); return `${body}+`; });
    assert.deepEqual(seen, ['x', 'x!']);
    assert.deepEqual({ ...row() }, { body: 'x!+', version: 3 });
    assert.equal(result.version, 3);
  },
  'conflict-after-three-attempts': async () => {
    const updateDoc = load(); const { db, foreignWrite, row } = fresh(); let calls = 0;
    const error = await updateDoc(db, 'd1', async (body) => { calls += 1; foreignWrite(); return `${body}+`; }).then(() => null, (e) => e);
    assert.ok(error); assert.equal(error.code, 'CONFLICT'); assert.equal(calls, 3);
    assert.equal(row().body, 'x!!!');
  },
  'missing-doc-not-found': async () => {
    const updateDoc = load(); const { db } = fresh();
    const error = await updateDoc(db, 'nope', async (body) => body).then(() => null, (e) => e);
    assert.ok(error); assert.equal(error.code, 'NOT_FOUND');
  },
});
