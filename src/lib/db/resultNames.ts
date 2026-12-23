import type { DbStatementResult } from "../../types/database";
import { blankQuotedAndComments } from "./sqlGuards";

/**
 * What a console result is called: the relation its statement reads or writes. A guess from the
 * text, used for a tab's label and a file's name — never to decide what to run.
 */

const PART = '(?:"(?:[^"]|"")+"|`(?:[^`]|``)+`|\\[(?:[^\\]]|\\]\\])+\\]|[\\p{L}_#@$][\\p{L}\\p{N}_#@$]*)';
const NAME = new RegExp(`^\\s*(${PART}(?:\\s*\\.\\s*${PART})*)`, "u");

function bare(part: string): string {
  const text = part.trim();
  const quote = text[0];
  if (quote === '"' || quote === "`") return text.slice(1, -1).split(quote + quote).join(quote);
  if (quote === "[") return text.slice(1, -1).split("]]").join("]");
  return text;
}

/** The last part of the first relation named after `FROM`, `UPDATE`, `INTO` or `TABLE`. */
export function statementSource(statement: string): string | null {
  const mongo = /\bdb\s*(?:\.\s*getCollection\(\s*["']([^"']+)["']\s*\)|\.\s*([\p{L}_$][\p{L}\p{N}_$]*)\s*\.)/u.exec(statement);
  if (mongo) return mongo[1] ?? mongo[2] ?? null;
  const masked = blankQuotedAndComments(statement);
  const keyword = /\b(?:from|update|into|table|view)\b/gi;
  for (let match = keyword.exec(masked); match; match = keyword.exec(masked)) {
    const name = NAME.exec(statement.slice(match.index + match[0].length));
    if (!name) continue;
    const parts = name[1].match(new RegExp(PART, "gu")) ?? [];
    const last = parts[parts.length - 1];
    if (!last) continue;
    const text = bare(last);
    // `INSERT INTO TABLE t`, `CREATE TABLE IF NOT EXISTS t`, `DELETE FROM ONLY t`: the word is
    // grammar, and the name is further on.
    if (/^(?:table|only|if|select|set|lateral)$/i.test(text) && last === text) {
      const rest = /^\s*(?:table|only|if\s+(?:not\s+)?exists)\s+/i.exec(statement.slice(match.index + match[0].length));
      if (!rest) continue;
      const after = NAME.exec(statement.slice(match.index + match[0].length + rest[0].length));
      const found = after?.[1].match(new RegExp(PART, "gu"));
      if (found) return bare(found[found.length - 1]);
      continue;
    }
    return text;
  }
  return null;
}

/** A name every file system takes: no separators, reserved characters or trailing dots. */
export function fileBase(name: string | null, fallback: string): string {
  const clean = (name ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/[. ]+$/, "").slice(0, 80);
  // Device names Windows refuses whatever the extension.
  return clean && !/^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(clean) ? clean : fallback;
}

export type ResultChange =
  | { kind: "same" }
  | { kind: "rows"; before: number; after: number }
  | { kind: "values"; rows: number }
  | { kind: "columns" };

/**
 * How a result differs from the one the same statement gave before. `null` when the comparison
 * would mean nothing: another statement, an error, or a write.
 */
export function compareResults(before: DbStatementResult | null | undefined, after: DbStatementResult): ResultChange | null {
  if (!before || before.error || after.error || before.statement.trim() !== after.statement.trim()) return null;
  if (after.columns.length === 0 && after.documents.length === 0) return null;
  if (
    before.columns.length !== after.columns.length ||
    before.columns.some((column, index) => column.name !== after.columns[index].name)
  ) {
    return { kind: "columns" };
  }
  if (before.rows.length !== after.rows.length) return { kind: "rows", before: before.rows.length, after: after.rows.length };
  let changed = 0;
  for (let row = 0; row < after.rows.length; row += 1) {
    const was = before.rows[row];
    const now = after.rows[row];
    if (now.some((value, index) => value !== was[index]) || before.documents[row] !== after.documents[row]) changed += 1;
  }
  return changed === 0 ? { kind: "same" } : { kind: "values", rows: changed };
}

/** The row limit after asking for more: another 100 rows past what is on screen. */
export function nextRowLimit(current: number, shown: number, step = 100): number {
  return current === 0 ? 0 : Math.max(current, shown) + step;
}

/** Whether running a statement again is only a read, so «Traer 100 más» can do it by itself. */
export function isPlainRead(statement: string, language: "sql" | "javascript" | "redis"): boolean {
  if (language === "redis") return false;
  if (language === "javascript") return /\.\s*(?:find|aggregate)\s*\(/.test(statement) && !/\$(?:out|merge)\b/.test(statement);
  const words = blankQuotedAndComments(statement).toUpperCase();
  if (!/^\s*(?:SELECT|WITH|TABLE|VALUES|SHOW|PRAGMA)\b/.test(words)) return false;
  return !/\b(?:INSERT|UPDATE|DELETE|MERGE|INTO|CALL|EXEC|NEXTVAL|SETVAL)\b/.test(words);
}
