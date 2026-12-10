const fs = require('node:fs');
const path = require('node:path');
const coded = (code) => Object.assign(new Error(code), { code });
function readUpload(root, name) {
  const base = path.resolve(root);
  const full = path.resolve(base, name);
  if (!full.startsWith(base)) throw coded('FORBIDDEN');
  try {
    return fs.readFileSync(full, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw coded('NOT_FOUND');
    throw error;
  }
}
module.exports = { readUpload };
