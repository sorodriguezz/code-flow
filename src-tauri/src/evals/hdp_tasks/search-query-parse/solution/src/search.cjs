const KEYS = new Set(['page', 'size', 'sort', 'tags']);

function bad(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function integer(value, name, min, max, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw bad(`${name} must be a whole number`);
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw bad(`${name} out of range`);
  return n;
}

function parse(query) {
  for (const key of Object.keys(query)) if (!KEYS.has(key)) throw bad(`unknown parameter ${key}`);
  const sort = query.sort === undefined ? 'name' : query.sort;
  if (sort !== 'name' && sort !== 'created') throw bad('sort');
  let tags = [];
  if (query.tags !== undefined) {
    if (typeof query.tags !== 'string') throw bad('tags');
    tags = [...new Set(query.tags.split(',').map((t) => t.trim()).filter(Boolean))];
  }
  return {
    page: integer(query.page, 'page', 1, Number.MAX_SAFE_INTEGER, 1),
    size: integer(query.size, 'size', 1, 100, 20),
    sort,
    tags,
  };
}

async function search(query, repo) {
  return repo.find(parse(query));
}

module.exports = { search };
