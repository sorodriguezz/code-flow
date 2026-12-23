/** The explorer's search: requests by anything written in them, folders and collections by name. */
import type { ApiCollection, ApiFolder, ApiRequestRow, ApiRequestSpec, KeyValue } from "../../types/api";

/** Where a request matched, when it is not somewhere the result already shows. */
export type SearchPlace = "name" | "method" | "url" | "description" | "headers" | "params" | "body" | "folder";

export type SearchHit =
  | { kind: "request"; collectionId: string; request: ApiRequestRow; place: SearchPlace }
  | { kind: "folder"; collectionId: string; folder: ApiFolder };

export interface SearchOutcome {
  hits: SearchHit[];
  /** How many there were before the list was cut. */
  total: number;
}

interface Fields {
  description: string;
  headers: string;
  params: string;
  body: string;
}

/** A row's searchable text, once per row object: rows are replaced, never mutated, when they change,
 *  and parsing every spec of a large workspace on every keystroke would be felt. */
const FIELDS = new WeakMap<ApiRequestRow, Fields>();

function rowsText(rows: KeyValue[] | undefined): string {
  return (rows ?? []).map((row) => `${row.key} ${row.value} ${row.description ?? ""}`).join("\n").toLowerCase();
}

function fieldsOf(row: ApiRequestRow): Fields {
  const cached = FIELDS.get(row);
  if (cached) return cached;
  let spec: Partial<ApiRequestSpec> = {};
  try {
    spec = JSON.parse(row.spec) as Partial<ApiRequestSpec>;
  } catch {
    // A row whose spec is corrupt is still found by its name and address.
  }
  const body = spec.body;
  const bodyText =
    body?.mode === "raw"
      ? body.raw
      : body?.mode === "graphql"
        ? `${body.graphql?.query ?? ""}\n${body.graphql?.variables ?? ""}`
        : body?.mode === "urlencoded"
          ? rowsText(body.urlencoded)
          : body?.mode === "formdata"
            ? rowsText(body.formdata)
            : "";
  const fields: Fields = {
    description: (spec.description ?? "").toLowerCase(),
    headers: rowsText(spec.headers),
    params: `${rowsText(spec.params)}\n${rowsText(spec.pathVars)}`,
    body: (bodyText ?? "").toLowerCase(),
  };
  FIELDS.set(row, fields);
  return fields;
}

function placeOf(row: ApiRequestRow, needle: string): SearchPlace | null {
  if (row.name.toLowerCase().includes(needle)) return "name";
  if (row.method.toLowerCase() === needle) return "method";
  if (row.url.toLowerCase().includes(needle)) return "url";
  const fields = fieldsOf(row);
  if (fields.description.includes(needle)) return "description";
  if (fields.headers.includes(needle)) return "headers";
  if (fields.params.includes(needle)) return "params";
  if (fields.body.includes(needle)) return "body";
  return null;
}

/** What each place is worth: a name typed is a name looked for, so those come first. */
const RANK: Record<SearchPlace, number> = { name: 0, method: 1, url: 1, folder: 2, description: 3, headers: 4, params: 4, body: 5 };

export function searchCollections(
  query: string,
  collections: ApiCollection[],
  folders: ApiFolder[],
  requests: ApiRequestRow[],
  limit: number,
): SearchOutcome {
  const needle = query.trim().toLowerCase();
  if (needle === "") return { hits: [], total: 0 };
  const matchingFolders = folders.filter((folder) => `${folder.name}\n${folder.description ?? ""}`.toLowerCase().includes(needle));
  const inside = new Set(folders.filter((folder) => folder.name.toLowerCase().includes(needle)).map((folder) => folder.id));

  const ranked: { hit: SearchHit; rank: number }[] = matchingFolders.map((folder) => ({
    hit: { kind: "folder", collectionId: folder.collection_id, folder },
    rank: 0,
  }));
  for (const request of requests) {
    const place = placeOf(request, needle) ?? (request.folder_id !== null && inside.has(request.folder_id) ? "folder" : null);
    if (place) ranked.push({ hit: { kind: "request", collectionId: request.collection_id, request, place }, rank: RANK[place] });
  }

  const order = new Map(collections.map((collection, index) => [collection.id, index]));
  const kept = ranked
    .map((entry, index) => ({ ...entry, index }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit)
    // Cut by relevance, then read by collection: the results are grouped under each one's name.
    .sort(
      (a, b) =>
        (order.get(a.hit.collectionId) ?? Infinity) - (order.get(b.hit.collectionId) ?? Infinity) || a.rank - b.rank || a.index - b.index,
    );
  return { hits: kept.map((entry) => entry.hit), total: ranked.length };
}
