import { dbChildren, dbSchemaCatalog, dbSchemaDiagram, dbSchemaObjects } from "../tauri/dbCommands";
import { parseSpec, useDbStore } from "../../state/dbStore";
import { engineInfo, type DbNodeKind, type DbNodeRef } from "../../types/database";

/**
 * Finding things by name across the connected servers, whether or not the tree was ever opened on
 * them — what ⌘O and the explorer's search box look through.
 */

/** One object any connected server has, as the search lists it. */
export interface FoundObject {
  connectionId: string;
  database: string | null;
  schema: string | null;
  name: string;
  kind: DbNodeKind;
}

/**
 * Per connection, what was read and when — so ⌘O a second time is instant. Five minutes: long
 * enough to search repeatedly while working, short enough that a table made meanwhile turns up.
 */
const cache = new Map<string, { at: number; objects: FoundObject[] }>();
const CACHE_MS = 5 * 60_000;

/**
 * Reads every object of every schema a connection shows — the catalog, then one objects query per
 * schema. Only connected connections are searched: dialling every saved server to answer a search
 * would be the surprise, and the slow part.
 */
export async function indexConnection(connectionId: string): Promise<FoundObject[]> {
  const hit = cache.get(connectionId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.objects;
  const row = useDbStore.getState().connections.find((c) => c.id === connectionId);
  if (!row) return [];
  const engine = engineInfo(row.kind);
  const config = parseSpec(row);
  const visible = config?.schemas_filtered ? new Set(config.visible_schemas) : null;
  const groups = await dbSchemaCatalog(connectionId);
  const scopes: DbNodeRef[] = [];
  for (const group of groups) {
    if (engine.sql && !engine.databaseIsSchema && group.schemas.length > 0) {
      for (const schema of group.schemas) {
        if (visible && !visible.has(schema)) continue;
        scopes.push({ kind: "schema", database: group.database, schema, name: schema });
      }
    } else {
      scopes.push({ kind: "database", database: group.database, schema: null, name: group.database });
    }
  }
  const objects: FoundObject[] = [];
  // A few schemas at a time: a server with hundreds of them should not get hundreds of queries at once.
  for (let at = 0; at < scopes.length; at += 4) {
    const batch = await Promise.all(
      scopes.slice(at, at + 4).map((scope) =>
        dbSchemaObjects(connectionId, scope, crypto.randomUUID())
          .then((found) => ({ scope, found }))
          .catch(() => ({ scope, found: [] })),
      ),
    );
    for (const { scope, found } of batch) {
      for (const object of found) {
        objects.push({
          connectionId,
          database: scope.database,
          schema: scope.kind === "schema" ? scope.schema : engine.databaseIsSchema ? scope.database : null,
          name: object.name,
          kind: object.kind,
        });
      }
    }
  }
  cache.set(connectionId, { at: Date.now(), objects });
  return objects;
}

/** Subsequence match with a score: an exact or prefix match first, then the tighter the better. */
export function score(name: string, query: string): number | null {
  const lower = name.toLowerCase();
  if (lower === query) return 0;
  if (lower.startsWith(query)) return 1 + lower.length / 1000;
  const contains = lower.indexOf(query);
  if (contains >= 0) return 2 + contains / 100;
  let at = 0;
  let gaps = 0;
  for (const char of query) {
    const next = lower.indexOf(char, at);
    if (next < 0) return null;
    gaps += next - at;
    at = next + 1;
  }
  return 3 + gaps / 100;
}

/** A column, and the table it belongs to. */
export interface FoundColumn extends FoundObject {
  column: string;
  type: string;
}

const columnCache = new Map<string, { at: number; columns: FoundColumn[] }>();

/**
 * Every column of every table a connection shows, read a schema at a time and kept as long as the
 * objects are. SQL engines only: a document store has no columns to list.
 */
export async function indexColumns(connectionId: string): Promise<FoundColumn[]> {
  const hit = columnCache.get(connectionId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.columns;
  const row = useDbStore.getState().connections.find((c) => c.id === connectionId);
  if (!row || !engineInfo(row.kind).sql) return [];
  const scopes = new Map<string, DbNodeRef>();
  for (const object of await indexConnection(connectionId)) {
    const node: DbNodeRef = engineInfo(row.kind).databaseIsSchema || !object.schema
      ? { kind: "database", database: object.database, schema: null, name: object.database }
      : { kind: "schema", database: object.database, schema: object.schema, name: object.schema };
    scopes.set(`${object.database}|${object.schema}`, node);
  }
  const columns: FoundColumn[] = [];
  const list = [...scopes.values()];
  for (let at = 0; at < list.length; at += 4) {
    const batch = await Promise.all(
      list.slice(at, at + 4).map((scope) =>
        dbSchemaDiagram(connectionId, scope, crypto.randomUUID())
          .then((diagram) => ({ scope, tables: diagram.tables }))
          .catch(() => ({ scope, tables: [] })),
      ),
    );
    for (const { scope, tables } of batch) {
      for (const table of tables) {
        for (const column of table.columns) {
          columns.push({
            connectionId,
            database: scope.database,
            schema: scope.kind === "schema" ? scope.schema : engineInfo(row.kind).databaseIsSchema ? scope.database : null,
            name: table.name,
            kind: table.kind,
            column: column.name,
            type: column.data_type,
          });
        }
      }
    }
  }
  columnCache.set(connectionId, { at: Date.now(), columns });
  return columns;
}

/** Forgets what was read of a connection — it was disconnected, or its settings changed. */
export function forgetIndex(connectionId: string) {
  cache.delete(connectionId);
  columnCache.delete(connectionId);
}

/** The columns of the tables a statement names, for guessing which one was meant. */
export async function columnsOf(
  connectionId: string,
  database: string | null,
  tables: { schema: string | null; name: string }[],
): Promise<string[]> {
  const row = useDbStore.getState().connections.find((c) => c.id === connectionId);
  if (!row) return [];
  const engine = engineInfo(row.kind);
  const known = await indexConnection(connectionId).catch(() => [] as FoundObject[]);
  const found = await Promise.all(
    tables.slice(0, 6).map((table) => {
      const match = known.find(
        (object) =>
          object.name.toLowerCase() === table.name.toLowerCase() &&
          (!table.schema || object.schema?.toLowerCase() === table.schema.toLowerCase()) &&
          (!database || engine.databaseIsSchema || !object.database || object.database === database),
      );
      if (!match) return Promise.resolve([] as string[]);
      return dbChildren(connectionId, { kind: "column_folder", database: match.database, schema: match.schema, name: match.name })
        .then((nodes) => nodes.map((node) => node.name))
        .catch(() => [] as string[]);
    }),
  );
  return found.flat();
}
