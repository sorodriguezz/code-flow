const COLUMNS = { name: 'name', price: 'price', created: 'created_at' };
const DIRECTIONS = { asc: 'ASC', desc: 'DESC' };
function search(db, { q = '', sort = 'name', dir = 'asc' } = {}) {
  if (!Object.hasOwn(COLUMNS, sort)) throw new Error(`unsupported sort: ${sort}`);
  if (!Object.hasOwn(DIRECTIONS, String(dir).toLowerCase())) throw new Error(`unsupported direction: ${dir}`);
  const pattern = `%${String(q).replace(/[\\%_]/g, '\\$&')}%`;
  const sql = `SELECT id, name, price FROM products WHERE name LIKE ? ESCAPE '\\' ORDER BY ${COLUMNS[sort]} ${DIRECTIONS[String(dir).toLowerCase()]}, id`;
  return db.prepare(sql).all(pattern);
}
module.exports = { search };
