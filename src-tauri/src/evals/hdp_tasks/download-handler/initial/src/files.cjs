const fs = require('node:fs');
const path = require('node:path');
function readUpload(root, name) {
  return fs.readFileSync(path.join(root, name), 'utf8');
}
module.exports = { readUpload };
