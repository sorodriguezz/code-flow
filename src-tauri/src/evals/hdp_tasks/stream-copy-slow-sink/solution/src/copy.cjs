const { pipeline } = require('node:stream/promises');

async function copy(readable, writable) {
  await pipeline(readable, writable);
}

module.exports = { copy };
