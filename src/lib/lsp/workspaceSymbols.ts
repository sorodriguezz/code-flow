import { currentRepoPath, requestTo, runningSessions } from "./client";
import { relPathFromFileUri, type LspRange } from "./protocol";

/**
 * ⌘T's symbols from the project's own language servers — `workspace/symbol`.
 *
 * The symbol palette's index (the Map's) knows the languages it parses; a running server knows its
 * own language completely, Rust's traits and Go's methods included. This asks every running server
 * that declared `workspaceSymbolProvider` and hands back one flat, de-duplicated list in the
 * repository's terms: a repo-relative path and a 1-based line, never a `file://` URI. Symbols the
 * servers place outside the repository (the standard library, dependencies) are left out — there is
 * no tab to open them in.
 */

export interface WorkspaceSymbolHit {
  name: string;
  /** LSP's `SymbolKind` as a lower-case word: `function`, `class`, `method`, `struct`… */
  kind: string;
  /** Repo-relative, forward-slashed. */
  path: string;
  /** 1-based. */
  line: number;
  /** 1-based. */
  column: number;
  /** The enclosing symbol, when the server named one (`impl Store`, a class). */
  container?: string;
  /** The catalogue id of the server that answered (`rust-analyzer`, `pyright`, `gopls`). */
  source: string;
}

/** `SymbolInformation` (the old shape) or `WorkspaceSymbol` (3.17, whose range may be left out). */
export interface LspWorkspaceSymbol {
  name: string;
  kind?: number;
  containerName?: string;
  location: { uri: string; range?: LspRange };
}

const KIND_NAMES = [
  "file", "file", "module", "namespace", "package", "class", "method", "property", "field",
  "constructor", "enum", "interface", "function", "variable", "constant", "string", "number",
  "boolean", "array", "object", "key", "null", "enumMember", "struct", "event", "operator",
  "typeParameter",
];

export function symbolKindName(kind: number | undefined): string {
  return KIND_NAMES[kind ?? 12] ?? "variable";
}

/**
 * One server's answer in the repository's terms — pure, so it can be tested without a server.
 * `seen` carries the keys already taken, so a symbol two servers both report is listed once.
 */
export function normalizeWorkspaceSymbols(
  repoPath: string,
  answer: LspWorkspaceSymbol[] | null | undefined,
  source: string,
  seen: Set<string> = new Set(),
): WorkspaceSymbolHit[] {
  const hits: WorkspaceSymbolHit[] = [];
  for (const symbol of answer ?? []) {
    if (!symbol?.name || !symbol.location?.uri) continue;
    const path = relPathFromFileUri(repoPath, symbol.location.uri);
    if (!path) continue;
    const line = (symbol.location.range?.start.line ?? 0) + 1;
    const column = (symbol.location.range?.start.character ?? 0) + 1;
    const key = `${symbol.name}\u0000${path}\u0000${line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push({
      name: symbol.name,
      kind: symbolKindName(symbol.kind),
      path,
      line,
      column,
      container: symbol.containerName || undefined,
      source,
    });
  }
  return hits;
}

/**
 * Asks every running server of the open project for symbols matching `query`.
 *
 * Resolves to `[]` — never rejects — when `repoPath` is not the project whose servers are running,
 * when none of them answers `workspace/symbol`, or when they all fail: the palette treats this as
 * one more source next to its own index, and a missing source is not an error.
 *
 * `limit` caps the whole list (default 200). The server's own order is kept: it already ranks by how
 * well each name matches.
 */
export async function queryWorkspaceSymbols(
  repoPath: string,
  query: string,
  options: { limit?: number } = {},
): Promise<WorkspaceSymbolHit[]> {
  const current = currentRepoPath();
  if (!current || current.replace(/[\\/]+$/, "") !== repoPath.replace(/[\\/]+$/, "")) return [];
  const limit = options.limit ?? 200;
  const targets = runningSessions().filter((session) => Boolean(session.capabilities?.workspaceSymbolProvider));
  const answers = await Promise.all(
    targets.map(async (session) => ({
      source: session.serverId,
      answer: await requestTo<LspWorkspaceSymbol[]>(session.id, "workspace/symbol", { query }),
    })),
  );
  const seen = new Set<string>();
  const hits = answers.flatMap(({ source, answer }) => normalizeWorkspaceSymbols(current, answer, source, seen));
  return hits.slice(0, limit);
}
