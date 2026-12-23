import { blankQuotedAndComments } from "./sqlGuards";

/**
 * The `SELECT COUNT(*)` that says how many rows an `UPDATE` or a `DELETE` would touch.
 *
 * Only for the shape that can be turned into a count without guessing: one table and its own
 * `WHERE`. A join, a `USING`, a `LIMIT`/`TOP`, a CTE — anything whose rows are decided elsewhere —
 * gives `null`, and the question says the count could not be made instead of a wrong number.
 */
export function countStatement(statement: string): string | null {
  const text = statement.trim().replace(/;\s*$/, "");
  const masked = blankQuotedAndComments(text);
  if (masked.includes(";")) return null;
  const head = /^\s*(?:update|delete\s+from)\b(?:\s+only\b)?/i.exec(masked);
  if (!head) return null;
  if (/\b(?:returning|output|limit|top|using|join)\b/i.test(masked)) return null;
  const words = topLevel(masked);
  const where = words.find((word) => word.text === "WHERE");
  const isUpdate = /^\s*update/i.test(head[0]);
  const set = isUpdate ? words.find((word) => word.text === "SET") : undefined;
  if (isUpdate && !set) return null;
  // `UPDATE t SET … FROM other`: the rows come from a join.
  if (words.some((word) => word.text === "FROM" && word.at > head[0].length && (!where || word.at < where.at))) return null;
  const target = text.slice(head[0].length, set?.at ?? where?.at ?? text.length).trim();
  if (!target || target.includes(",")) return null;
  // `WHERE CURRENT OF cursor` names a row, not a condition; `ORDER BY` follows a MySQL limit.
  if (where && /^\s*where\s+current\s+of\b/i.test(masked.slice(where.at))) return null;
  if (words.some((word) => word.text === "ORDER" && where && word.at > where.at)) return null;
  return `SELECT COUNT(*) FROM ${target}${where ? ` ${text.slice(where.at)}` : ""}`;
}

function topLevel(masked: string): { text: string; at: number }[] {
  const out: { text: string; at: number }[] = [];
  let depth = 0;
  const pattern = /[A-Za-z_][\w$#@]*|[()]/g;
  for (let match = pattern.exec(masked); match; match = pattern.exec(masked)) {
    if (match[0] === "(") depth += 1;
    else if (match[0] === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0) out.push({ text: match[0].toUpperCase(), at: match.index });
  }
  return out;
}

/**
 * The statement that opens a transaction, for a write that is reviewed before it is made final —
 * `null` on the engines whose console can't hold one open.
 */
export function beginStatement(kind: string): string | null {
  switch (kind) {
    case "postgres":
    case "supabase":
    case "sqlite":
      return "BEGIN";
    case "mysql":
    case "mariadb":
      return "START TRANSACTION";
    case "sqlserver":
      return "BEGIN TRANSACTION";
    default:
      return null;
  }
}

/** Whether every statement can be undone by a rollback: rows only, and no transaction words. */
export function canHoldForReview(statement: string): boolean {
  const masked = blankQuotedAndComments(statement);
  const pieces = masked.split(";").filter((piece) => piece.trim());
  return pieces.length > 0 && pieces.every((piece) => /^\s*(?:update|delete|insert|merge|with|select|replace)\b/i.test(piece));
}
