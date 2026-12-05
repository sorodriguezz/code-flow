/**
 * The files of «Exportar código» as a tree (user, 2026-12-04: «¿qué pasa si son más de 40
 * archivos?» — one tab per file filled half the dialog). Folders fold and say how many files they
 * hold and how many replace one in the repository; a search opens every folder it matches in; each
 * file and folder can be left out of the write.
 *
 * Pure: the dialog keeps the state (search, filter, open folders, left out) and draws these rows.
 */

export type ExportFilter = "all" | "fresh" | "replace";

export interface ExportEntry {
  path: string;
  /** Already in the repository's folder: writing replaces it. */
  replaces: boolean;
}

export type ExportRow =
  | { kind: "folder"; key: string; name: string; depth: number; open: boolean; count: number; replacing: number; files: string[] }
  | { kind: "file"; path: string; name: string; depth: number; replaces: boolean };

interface Folder {
  folders: Map<string, Folder>;
  files: ExportEntry[];
}

/** Whether `path` is one the repository already has, given the preview's `existing` (folder-prefixed). */
export function marksReplaced(paths: string[], existing: string[]): ExportEntry[] {
  return paths.map((path) => ({ path, replaces: existing.some((e) => e === path || e.endsWith(`/${path}`)) }));
}

/** The rows to draw: folders first, each with its files when open; then the files at the top. */
export function treeRows(entries: ExportEntry[], opts: { query: string; filter: ExportFilter; open: Set<string> }): ExportRow[] {
  const q = opts.query.trim().toLowerCase();
  const shown = entries.filter(
    (e) => (!q || e.path.toLowerCase().includes(q)) && (opts.filter === "all" || (opts.filter === "replace" ? e.replaces : !e.replaces)),
  );
  const top: Folder = { folders: new Map(), files: [] };
  for (const e of shown) {
    const parts = e.path.split("/");
    let at = top;
    for (const dir of parts.slice(0, -1)) {
      if (!at.folders.has(dir)) at.folders.set(dir, { folders: new Map(), files: [] });
      at = at.folders.get(dir)!;
    }
    at.files.push(e);
  }
  const all = (f: Folder): ExportEntry[] => [...[...f.folders.values()].flatMap(all), ...f.files];
  const rows: ExportRow[] = [];
  const walk = (f: Folder, prefix: string, depth: number) => {
    for (const [name, sub] of [...f.folders.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const key = prefix ? `${prefix}/${name}` : name;
      const inside = all(sub);
      // A search shows what it found wherever it is.
      const open = !!q || opts.open.has(key);
      rows.push({ kind: "folder", key, name, depth, open, count: inside.length, replacing: inside.filter((e) => e.replaces).length, files: inside.map((e) => e.path) });
      if (open) walk(sub, key, depth + 1);
    }
    for (const e of f.files) rows.push({ kind: "file", path: e.path, name: e.path.split("/").pop() ?? e.path, depth, replaces: e.replaces });
  };
  walk(top, "", 0);
  return rows;
}

/** The folders open at first: every one while the export is short, none past that. */
export function initiallyOpen(paths: string[], limit = 30): Set<string> {
  if (paths.length > limit) return new Set();
  const out = new Set<string>();
  for (const p of paths) {
    const parts = p.split("/").slice(0, -1);
    parts.forEach((_, i) => out.add(parts.slice(0, i + 1).join("/")));
  }
  return out;
}
