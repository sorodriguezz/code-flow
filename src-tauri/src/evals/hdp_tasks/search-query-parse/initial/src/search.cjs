async function search(query, repo) {
  return repo.find({
    page: query.page,
    size: query.size,
    sort: query.sort,
    tags: query.tags,
  });
}

module.exports = { search };
