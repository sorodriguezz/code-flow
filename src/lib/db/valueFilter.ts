import { engineInfo, type DbKind } from "../../types/database";

/**
 * Filters made by pointing at a value instead of writing a condition: right-click a cell, or pick
 * from a column's arrow. Each one is drawn as a chip and joined with `AND` to whatever is typed in
 * the filter box, which stays the user's own text.
 */
export type ValueFilterOp = "eq" | "ne" | "gt" | "lt" | "null" | "notNull";

export interface ValueFilter {
  column: string;
  /** The column's type as the engine names it — what decides how the value is written. */
  type: string;
  op: ValueFilterOp;
  /** `null` for the two NULL tests, which carry no value. */
  value: string | null;
}

/** An identifier in the engine's own quotes — the frontend's copy of `sqlgen::quote_ident`. */
export function quoteIdent(name: string, kind: DbKind): string {
  if (kind === "sqlserver") return `[${name.replace(/]/g, "]]")}]`;
  if (engineInfo(kind).databaseIsSchema) return `\`${name.replace(/`/g, "``")}\``;
  return `"${name.replace(/"/g, '""')}"`;
}

/** A string literal. MySQL reads `\` as an escape inside one, so there it is doubled first. */
export function quoteLiteral(value: string, kind: DbKind): string {
  const text = engineInfo(kind).databaseIsSchema ? value.replace(/\\/g, "\\\\") : value;
  return `'${text.replace(/'/g, "''")}'`;
}

const NUMERIC = /^(?:u?(?:tiny|small|medium|big)?int(?:eger)?\d*|number|numeric|decimal|dec|real|float\d*|double(?: precision)?|money|smallmoney|(?:big|small)?serial|long|long64|decimal128)\b/i;
const NUMBER = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;
/** Types no engine compares with `=`: only their NULL tests make sense. */
const NOT_COMPARABLE = /^(?:json|xml|point|line|lseg|box|path|polygon|circle|geometry|geography|text\[\]|image|ntext|clob|nclob|blob|bytea|object|array|bindata|.*blob)\b/i;

export function isNumericType(type: string): boolean {
  return NUMERIC.test(type.trim());
}

/** Whether a column of this type can be compared with a value at all. */
export function isComparable(type: string): boolean {
  const name = type.trim();
  // `jsonb` has equality in PostgreSQL; `json` does not. The `\b` above already tells them apart.
  return !NOT_COMPARABLE.test(name) && !name.endsWith("[]");
}

function sqlCondition(filter: ValueFilter, kind: DbKind): string {
  const column = quoteIdent(filter.column, kind);
  if (filter.op === "null" || (filter.op === "eq" && filter.value === null)) return `${column} IS NULL`;
  if (filter.op === "notNull" || (filter.op === "ne" && filter.value === null)) return `${column} IS NOT NULL`;
  const value = filter.value ?? "";
  const literal = isNumericType(filter.type) && NUMBER.test(value) ? value : quoteLiteral(value, kind);
  switch (filter.op) {
    case "gt":
      return `${column} > ${literal}`;
    case "lt":
      return `${column} < ${literal}`;
    case "ne":
      // Rows with no value are not equal to it either; `<>` alone would hide them without a word.
      return `(${column} <> ${literal} OR ${column} IS NULL)`;
    default:
      return `${column} = ${literal}`;
  }
}

function mongoValue(filter: ValueFilter): string {
  const value = filter.value ?? "";
  const type = filter.type.toLowerCase();
  if (type.includes("objectid")) return `ObjectId(${JSON.stringify(value)})`;
  if (type.startsWith("bool") && /^(?:true|false)$/.test(value)) return value;
  if (type.startsWith("date")) return `ISODate(${JSON.stringify(value)})`;
  if (isNumericType(filter.type) && NUMBER.test(value)) return value;
  return JSON.stringify(value);
}

function mongoCondition(filter: ValueFilter): string {
  const key = JSON.stringify(filter.column);
  if (filter.op === "null" || (filter.op === "eq" && filter.value === null)) return `{ ${key}: null }`;
  if (filter.op === "notNull" || (filter.op === "ne" && filter.value === null)) return `{ ${key}: { "$ne": null } }`;
  const value = mongoValue(filter);
  if (filter.op === "eq") return `{ ${key}: ${value} }`;
  return `{ ${key}: { "$${filter.op}": ${value} } }`;
}

/** Whether this engine's grid can be filtered this way: SQL tables and Mongo collections. */
export function supportsValueFilters(kind: DbKind): boolean {
  return engineInfo(kind).sql || kind === "mongodb";
}

/** The filter that is sent: the text the user applied, and every chip. */
export function composeFilter(text: string, filters: readonly ValueFilter[] | undefined, kind: DbKind): string {
  const typed = text.trim();
  if (!filters || filters.length === 0) return text;
  if (kind === "mongodb") {
    const parts = filters.map(mongoCondition);
    if (typed) parts.unshift(typed);
    return parts.length === 1 ? parts[0] : `{ "$and": [${parts.join(", ")}] }`;
  }
  const parts = filters.map((filter) => sqlCondition(filter, kind));
  // The line break before `)` keeps a trailing `-- comment` in the box from swallowing the rest.
  if (typed) parts.unshift(`(${typed}\n)`);
  return parts.join(" AND ");
}

/** Adds a chip. One of the same column and test takes the place of the one before. */
export function addFilter(filters: readonly ValueFilter[] | undefined, next: ValueFilter): ValueFilter[] {
  return [...(filters ?? []).filter((entry) => !(entry.column === next.column && entry.op === next.op)), next];
}

/** The commonest values of a column in the rows on screen, most frequent first. */
export function columnValues(
  rows: readonly (string | null)[][],
  index: number,
  limit = 8,
): { values: { value: string | null; count: number }[]; more: boolean } {
  const counts = new Map<string | null, number>();
  for (const row of rows) counts.set(row[index] ?? null, (counts.get(row[index] ?? null) ?? 0) + 1);
  const sorted = [...counts.entries()].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);
  return { values: sorted.slice(0, limit), more: sorted.length > limit };
}

/** A value short enough for a menu row or a chip. */
export function shortValue(value: string | null, max = 24): string {
  if (value === null) return "NULL";
  const line = value.replace(/\s+/g, " ").trim();
  if (line === "") return '""';
  return line.length > max ? `${line.slice(0, max)}…` : line;
}
