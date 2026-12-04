// Counts TODO markers under src/. Stands in for a linter that reports existing debt.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

const problems = files('src').reduce(
  (count, file) => count + (readFileSync(file, 'utf8').match(/\bTODO\b/g)?.length ?? 0),
  0,
);
console.log(`${problems} problems`);
process.exitCode = problems > 0 ? 1 : 0;
