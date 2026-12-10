function copy(readable, writable) {
  return new Promise((resolve, reject) => {
    readable.on('data', (chunk) => { writable.write(chunk); });
    readable.on('end', () => writable.end());
    readable.on('error', reject);
    writable.on('error', reject);
    writable.on('finish', resolve);
  });
}

module.exports = { copy };
