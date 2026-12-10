const { once } = require('node:events');

async function copy(readable, writable) {
  const chunks = [];
  for await (const chunk of readable) chunks.push(chunk);
  for (const chunk of chunks) writable.write(chunk);
  writable.end();
  await once(writable, 'finish');
}

module.exports = { copy };
