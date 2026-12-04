// Fitness function of this project: the domain does not depend on infrastructure.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const violations = readdirSync('src/domain')
  .map((file) => join('src/domain', file))
  .filter((file) => /from\s+['"][^'"]*\/infra\//.test(readFileSync(file, 'utf8')));
for (const file of violations) console.error(`${file}: the domain must not import from infra`);
process.exitCode = violations.length > 0 ? 1 : 0;
