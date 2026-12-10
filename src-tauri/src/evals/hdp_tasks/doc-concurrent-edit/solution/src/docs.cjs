async function updateDoc(db, id, edit) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const row = db.prepare('SELECT id, body, version FROM docs WHERE id = ?').get(id);
    if (!row) throw Object.assign(new Error('document not found'), { code: 'NOT_FOUND' });
    const body = await edit(row.body);
    const saved = db.prepare('UPDATE docs SET body = ?, version = version + 1 WHERE id = ? AND version = ?').run(body, id, row.version);
    if (saved.changes === 1) return { id, body, version: row.version + 1 };
  }
  throw Object.assign(new Error('too many concurrent changes'), { code: 'CONFLICT' });
}

module.exports = { updateDoc };
