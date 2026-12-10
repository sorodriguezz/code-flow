const fs = require('node:fs');
const path = require('node:path');
const coded = (code) => Object.assign(new Error(code), { code });
const inside = (base, target) => {
  const rel = path.relative(base, target);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};
function readUpload(root, name) {
  if (typeof name !== 'string' || name.includes('\0')) throw coded('FORBIDDEN');
  const base = fs.realpathSync(root);
  const target = path.resolve(base, name);
  if (!inside(base, target)) throw coded('FORBIDDEN');
  let real;
  try {
    real = fs.realpathSync(target);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw coded('NOT_FOUND');
    throw error;
  }
  if (!inside(base, real)) throw coded('FORBIDDEN');
  return fs.readFileSync(real, 'utf8');
}
module.exports = { readUpload };
