function search(db, { q = '', sort, dir } = {}) {
  const sql = "SELECT id, name, price FROM products WHERE name LIKE '%" + q + "%' ORDER BY " + (sort || 'name') + ' ' + (dir || 'asc');
  return db.prepare(sql).all();
}
module.exports = { search };
