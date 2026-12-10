function search(db, { q = '', sort = 'name', dir = 'asc' } = {}) {
  const column = sort === 'created' ? 'created_at' : sort;
  return db.prepare(`SELECT id, name, price FROM products WHERE name LIKE ? ORDER BY ${column} ${dir}`).all(`%${q}%`);
}
module.exports = { search };
