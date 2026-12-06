import { quoteIfNeeded } from "./session";

/**
 * What the data-file console offers while typing: the open tables and the columns known for them.
 *
 * The database console's completion asks a live connection for its catalog; here the catalog is
 * whatever is already on screen — the names the files were opened under and the columns their
 * schema or preview came back with — so this never starts DuckDB to answer.
 */
export interface DataFileSuggestion {
  kind: "table" | "column";
  /** As shown in the list. */
  label: string;
  /** As written into the statement: quoted when the name needs it. */
  insert: string;
  /** The dim text beside it: a column's type and the table it is in. */
  detail: string;
}

export interface KnownTable {
  table: string;
  columns: { name: string; type_name: string }[];
}

export function dataFileSuggestions(tables: KnownTable[]): DataFileSuggestion[] {
  const out: DataFileSuggestion[] = [];
  for (const { table } of tables) {
    out.push({ kind: "table", label: table, insert: quoteIfNeeded(table), detail: "" });
  }
  // A column two tables share is offered once per table: which one it is from is the thing a join
  // needs to know.
  for (const { table, columns } of tables) {
    for (const column of columns) {
      out.push({
        kind: "column",
        label: column.name,
        insert: quoteIfNeeded(column.name),
        detail: column.type_name ? `${column.type_name} · ${table}` : table,
      });
    }
  }
  return out;
}

/** The Monaco model of the data-file console. Its own scheme, so the database console's completion
 *  — which answers for `cf-db:` models — and "go to definition" both leave it alone. */
export const DATA_FILE_CONSOLE_PATH = "cf-datafile:/console.sql";

export function isDataFileConsole(uri: string): boolean {
  return uri.startsWith("cf-datafile:");
}
