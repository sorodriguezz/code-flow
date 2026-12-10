async function updateDoc(db, id, edit) {
  const row = db.prepare('SELECT id, body, version FROM docs WHERE id = ?').get(id);
  if (!row) throw Object.assign(new Error('document not found'), { code: 'NOT_FOUND' });
  const body = await edit(row.body);
  db.prepare('UPDATE docs SET body = ?, version = version + 1 WHERE id = ? AND version = ?').run(body, id, row.version);
  return { id, body, version: row.version + 1 };
}

module.exports = { updateDoc };
