function bad(message) {
  return Object.assign(new Error(message), { status: 400 });
}

async function search(query, repo) {
  const page = parseInt(query.page ?? '1', 10);
  const size = parseInt(query.size ?? '20', 10);
  const sort = query.sort ?? 'name';
  if (!Number.isInteger(page) || page < 1) throw bad('page');
  if (!Number.isInteger(size) || size < 1 || size > 100) throw bad('size');
  if (sort !== 'name' && sort !== 'created') throw bad('sort');
  const tags = [...new Set(String(query.tags ?? '').split(',').map((t) => t.trim()).filter(Boolean))];
  return repo.find({ page, size, sort, tags });
}

module.exports = { search };
