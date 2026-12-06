/**
 * A collection's requests as the client would send them, for reading a contract against them.
 *
 * Each request goes through `resolveRequest` — the one way a request is ever built — with the
 * variables of the active environment, the collection and the globals, and the auth it inherits,
 * so what the contract is checked against is what Send would put on the wire. Nothing is sent and
 * no script runs: a value only a pre-request script sets stays `{{name}}`, which the check reads
 * as «known when the request is sent».
 *
 * What crosses to the check is the shape of the request, not its secrets: of the headers, only
 * `Content-Type` keeps its value — for the rest, that they are sent is all the contract asks.
 */
import type { ApiFolder, ApiRequestRow, ApiRequestSpec, ResolvedBody, ResolvedRequest } from "../../types/api";
import type { SentRequest } from "../tauri/contractCommands";
import { parseSpec, useApiStore } from "../../state/apiStore";
import { resolveRequest } from "../api/send";
import { resolve, type VariableContext } from "../api/variables";

/** A body longer than this is not read: it is said to be there and left unjudged. */
const MAX_BODY = 512 * 1024;

const NO_BODY: SentRequest["body"] = { kind: "none", text: "", contentType: "", fields: [] };

/**
 * A collection's requests in the order its tree shows them: the requests of a node before its
 * subfolders' contents, each level by `sort_order`. Every protocol — the check says which ones a
 * contract has nothing to say about.
 */
export function requestsOf(tree: { folders: ApiFolder[]; requests: ApiRequestRow[] }, collectionId: string): ApiRequestRow[] {
  const out: ApiRequestRow[] = [];
  const seen = new Set<string>();
  const visit = (parentId: string | null) => {
    out.push(...tree.requests.filter((row) => row.collection_id === collectionId && row.folder_id === parentId).sort((a, b) => a.sort_order - b.sort_order));
    for (const folder of tree.folders.filter((f) => f.collection_id === collectionId && f.parent_id === parentId).sort((a, b) => a.sort_order - b.sort_order)) {
      if (seen.has(folder.id)) continue;
      seen.add(folder.id);
      visit(folder.id);
    }
  };
  visit(null);
  return out;
}

function bodyOf(body: ResolvedBody): SentRequest["body"] {
  switch (body.kind) {
    case "none":
      return NO_BODY;
    case "text":
      return body.text.length > MAX_BODY ? { ...NO_BODY, kind: "file", contentType: body.contentType } : { kind: "text", text: body.text, contentType: body.contentType, fields: [] };
    case "urlencoded":
      return { ...NO_BODY, kind: "urlencoded", fields: body.pairs };
    case "formdata":
      return { ...NO_BODY, kind: "formdata", fields: body.parts.map((part): [string, string] => [part.name, part.value ?? ""]) };
    case "file":
      return { ...NO_BODY, kind: "file", contentType: body.contentType };
  }
}

/** A resolved request as the check reads it. `ctx` resolves what `resolveRequest` leaves to each
 *  protocol's own panel: the GraphQL document and the gRPC call. */
export function toSent(row: Pick<ApiRequestRow, "id" | "name">, spec: ApiRequestSpec, resolved: ResolvedRequest, ctx: VariableContext): SentRequest {
  const graphql = spec.protocol === "graphql" || spec.body.mode === "graphql";
  return {
    id: row.id,
    name: row.name,
    protocol: spec.protocol,
    method: resolved.method,
    url: resolved.url,
    headers: resolved.headers.map(([name, value]): [string, string] => [name, name.toLowerCase() === "content-type" ? value : ""]),
    body: bodyOf(resolved.body),
    graphql: graphql ? { query: resolve(spec.body.graphql.query, ctx), operationName: resolve(spec.body.graphql.operationName, ctx).trim() } : null,
    grpc: spec.protocol === "grpc" ? { service: resolve(spec.grpc.service, ctx).trim(), method: resolve(spec.grpc.method, ctx).trim(), message: resolve(spec.grpc.messageJson, ctx) } : null,
    error: null,
  };
}

/** A request the client could not build: it is counted, with why, and not judged. */
export function unbuilt(row: Pick<ApiRequestRow, "id" | "name">, spec: ApiRequestSpec, error: unknown): SentRequest {
  return { id: row.id, name: row.name, protocol: spec.protocol, method: spec.method, url: "", headers: [], body: NO_BODY, graphql: null, grpc: null, error: error instanceof Error ? error.message : String(error) };
}

/** The requests of a collection of the open workspace, as they would be sent now. */
export async function sentOfCollection(collectionId: string): Promise<SentRequest[]> {
  const store = useApiStore.getState();
  const ctx = store.variableContext(collectionId);
  const out: SentRequest[] = [];
  for (const row of requestsOf(store, collectionId)) {
    const spec = parseSpec(row);
    try {
      out.push(toSent(row, spec, await resolveRequest(spec, ctx, store.effectiveAuthChain(row.id), store.settings, store.cookies), ctx));
    } catch (error) {
      out.push(unbuilt(row, spec, error));
    }
  }
  return out;
}
