import { errorLocation } from "./errorLocation";

/**
 * A failed statement in words: what broke, where, and — when it is a misspelt name — the name that
 * was probably meant. Read out of the server's own text, which is always kept beside it.
 */
export type QueryErrorKind =
  | "column"
  | "table"
  | "syntax"
  | "permission"
  | "duplicate"
  | "required"
  | "reference"
  | "timeout"
  | "locked"
  | "connection";

export interface QueryErrorReading {
  kind: QueryErrorKind;
  /** The name or word the server complained about, without its qualifier or quotes. */
  word: string | null;
  /** 1-based line inside the statement, when it can be told. */
  line: number | null;
  /** 0-based offset of `word` in the statement, when it is there. */
  offset: number | null;
}

const NAME = `["'\`\\[]?([^"'\`\\]\\s,;]+)["'\`\\]]?`;

const RULES: { kind: QueryErrorKind; pattern: RegExp }[] = [
  // PostgreSQL, MySQL, SQL Server, SQLite, Oracle, IRIS — in that order inside each kind.
  { kind: "column", pattern: new RegExp(`column ${NAME} (?:of relation \\S+ )?does not exist`, "i") },
  { kind: "column", pattern: /unknown column '([^']+)'/i },
  { kind: "column", pattern: /invalid column name '([^']+)'/i },
  { kind: "column", pattern: /no such column:?\s*"?([^\s"]+)/i },
  { kind: "column", pattern: /has no column named (\S+)/i },
  { kind: "column", pattern: /ORA-00904:\s*((?:"[^"]+"\.?)+|[^:\s]+)\s*:?/i },
  { kind: "column", pattern: /field '([^']+)' not found/i },
  { kind: "table", pattern: new RegExp(`(?:relation|table|view) ${NAME} (?:does not|doesn't) exist`, "i") },
  { kind: "table", pattern: /invalid object name '([^']+)'/i },
  { kind: "table", pattern: /no such table:?\s*(\S+)/i },
  { kind: "table", pattern: /ORA-00942:[^"]*((?:"[^"]+"\.?)+)?/i },
  { kind: "table", pattern: /table '([^']+)' not found/i },
  { kind: "permission", pattern: /permission denied(?: for \w+ (\S+))?|command denied|access denied|insufficient privileges|ORA-01031/i },
  { kind: "duplicate", pattern: /duplicate key|duplicate entry|unique constraint|ORA-00001/i },
  { kind: "reference", pattern: /foreign key constraint|REFERENCE constraint|ORA-0229[12]/i },
  { kind: "required", pattern: /null value in column "([^"]+)"|column '([^']+)' cannot be null|cannot insert the value NULL into column '([^']+)'|NOT NULL constraint failed: (\S+)|ORA-01400/i },
  { kind: "locked", pattern: /deadlock|lock wait timeout|lock request time out|database is locked|lock timeout/i },
  { kind: "timeout", pattern: /statement timeout|query timed out|execution time exceeded|timeout expired/i },
  { kind: "connection", pattern: /connection (?:was )?(?:closed|refused|reset|lost)|server has gone away|broken pipe|terminating connection/i },
  { kind: "syntax", pattern: /syntax error at or near "([^"]+)"/i },
  { kind: "syntax", pattern: /incorrect syntax near (?:the keyword )?'([^']+)'/i },
  { kind: "syntax", pattern: /near "([^"]+)": syntax error/i },
  { kind: "syntax", pattern: /error in your sql syntax[\s\S]*?near '([^'\s]+)/i },
  { kind: "syntax", pattern: /syntax error|error in your sql syntax|incorrect syntax|ORA-009(?:00|33|36|07|22|23)/i },
];

/** `p."Totl"` → `Totl`: the part of a qualified name that was wrong. */
function lastPart(name: string): string {
  const quoted = /["'`[]([^"'`\]]+)["'`\]]\s*$/.exec(name);
  if (quoted) return quoted[1];
  return name.split(".").pop() ?? name;
}

function wordOffset(statement: string, word: string, from: number): number | null {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_$])${escaped}(?![\\p{L}\\p{N}_$])`, "giu");
  pattern.lastIndex = from;
  const found = pattern.exec(statement) ?? (from > 0 ? new RegExp(pattern.source, "giu").exec(statement) : null);
  return found ? found.index : null;
}

export function readQueryError(statement: string, message: string): QueryErrorReading | null {
  for (const { kind, pattern } of RULES) {
    const match = pattern.exec(message);
    if (!match) continue;
    const raw = match.slice(1).find((group) => group !== undefined);
    const word = raw ? lastPart(raw.replace(/[.;:]+$/, "")) || null : null;
    const spot = errorLocation(statement, message);
    const lines = statement.split("\n");
    const spotOffset = spot ? lines.slice(0, spot.line - 1).reduce((sum, line) => sum + line.length + 1, 0) + spot.column - 1 : null;
    const offset = word ? wordOffset(statement, word, spotOffset ?? 0) : spotOffset;
    const line = offset !== null ? statement.slice(0, offset).split("\n").length : (spot?.line ?? null);
    return { kind, word, line, offset };
  }
  return null;
}

/** Edits to turn one word into the other, counting two swapped letters as one. */
export function editDistance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j += 1) rows[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }
  }
  return rows[a.length][b.length];
}

/** The candidate that was probably meant, or `null` when none is close enough to offer. */
export function closestName(word: string, candidates: readonly string[]): string | null {
  const wanted = word.toLowerCase();
  // A third of the word, at least one letter and at most three: past that it is another name.
  const allowed = Math.min(3, Math.max(1, Math.floor(wanted.length / 3)));
  let best: { name: string; distance: number } | null = null;
  for (const name of new Set(candidates)) {
    const distance = editDistance(wanted, name.toLowerCase());
    // The same letters in another case are the fix on the engines that care about case.
    if (name === word || distance > allowed) continue;
    if (!best || distance < best.distance) best = { name, distance };
  }
  return best?.name ?? null;
}
