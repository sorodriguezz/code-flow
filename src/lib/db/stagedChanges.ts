import type { DbDataTab } from "../../state/dbStore";

/** One cell of a staged change, as it is and as it will be. */
export interface StagedCell {
  column: string;
  before: string | null;
  after: string | null;
}

export interface StagedChange {
  kind: "update" | "delete" | "insert";
  /** How the row is told apart: its primary key's values, or its number in the page. */
  row: string;
  cells: StagedCell[];
  /** The whole document, for a row that is edited as one. */
  document?: { before: string | null; after: string };
}

/**
 * A data tab's staged edits in words: one entry per statement and in the statements' own order —
 * `buildEdits` and the backend's preview follow the same one — so the two views line up.
 */
export function stagedChanges(tab: DbDataTab): StagedChange[] {
  const result = tab.result;
  if (!result) return [];
  const names = result.columns.map((column) => column.name);
  const keys = tab.columns.filter((column) => column.column?.primary_key && names.includes(column.name)).map((column) => column.name);
  const cell = (row: number, column: string) => result.rows[row]?.[names.indexOf(column)] ?? null;
  const label = (row: number) =>
    keys.length > 0 ? keys.map((key) => `${key} ${cell(row, key) ?? "NULL"}`).join(", ") : `#${tab.offset + row + 1}`;
  const numbers = (values: Iterable<string | number>) => [...new Set([...values].map(Number))].sort((a, b) => a - b);

  const out: StagedChange[] = [];
  for (const row of numbers(Object.keys(tab.replaced))) {
    if (tab.deleted.includes(row)) continue;
    out.push({ kind: "update", row: label(row), cells: [], document: { before: result.documents[row] ?? null, after: tab.replaced[row] } });
  }
  for (const row of numbers(Object.keys(tab.pending).map((key) => key.split(":")[0]))) {
    if (tab.deleted.includes(row) || row in tab.replaced) continue;
    const cells = Object.entries(tab.pending)
      .filter(([key]) => Number(key.split(":")[0]) === row)
      .map(([key, after]) => {
        const column = key.slice(key.indexOf(":") + 1);
        return { column, before: cell(row, column), after };
      });
    out.push({ kind: "update", row: label(row), cells });
  }
  for (const row of numbers(tab.deleted)) {
    out.push({ kind: "delete", row: label(row), cells: names.map((column) => ({ column, before: cell(row, column), after: null })) });
  }
  for (const values of tab.inserted) {
    const cells = values
      .map((after, index) => ({ column: names[index] ?? "", before: null, after }))
      .filter((entry) => entry.column !== "" && entry.after !== null);
    if (cells.length > 0) out.push({ kind: "insert", row: "", cells });
  }
  for (const after of tab.insertedDocs) out.push({ kind: "insert", row: "", cells: [], document: { before: null, after } });
  return out;
}
