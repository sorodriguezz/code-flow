import { fuzzyScore } from "./fuzzyPath";

/**
 * «Buscar en todo» — JetBrains' «Search Everywhere» — without React: what a query means, how the rows
 * are ranked and highlighted, and how the «Todo» tab groups them. `components/editor/SearchEverywhere`
 * draws it.
 */

export type SearchTab = "all" | "files" | "symbols" | "text" | "actions";

export const SEARCH_TABS: readonly SearchTab[] = ["all", "files", "symbols", "text", "actions"];

/** What the box holds, read: a prefix can pin a tab or switch to a mode of its own. */
export interface ParsedQuery {
  /** The tab a prefix sends the query to, or `null` to stay on the one picked. */
  tab: SearchTab | null;
  /** The query without its prefix, trimmed. */
  text: string;
  /** `line`: `:42` goes to a line of the open file. `help`: `?` lists the prefixes. `exact`: `"…"`
   *  matches the text as typed, case included. */
  mode: "normal" | "line" | "help" | "exact";
  line?: number;
  column?: number;
}

/**
 * The prefixes: `/` actions, `#` symbols, `"` exact text, `:N` (or `:N:C`) a line of the open file,
 * `?` alone the list of prefixes. Anything else is a plain query for the tab on screen.
 */
export function parseQuery(raw: string): ParsedQuery {
  if (raw.trim() === "?") return { tab: null, text: "", mode: "help" };
  const first = raw.trimStart()[0];
  const rest = raw.trimStart().slice(1);
  if (first === "/") return { tab: "actions", text: rest.trim(), mode: "normal" };
  if (first === "#") return { tab: "symbols", text: rest.trim(), mode: "normal" };
  if (first === '"') {
    const body = rest.endsWith('"') ? rest.slice(0, -1) : rest;
    return { tab: "text", text: body, mode: "exact" };
  }
  const line = /^:(\d*)(?::(\d*))?$/.exec(raw.trim());
  if (line) {
    const n = line[1] ? Number(line[1]) : undefined;
    const c = line[2] ? Number(line[2]) : undefined;
    return { tab: null, text: "", mode: "line", line: n && n > 0 ? n : undefined, column: c && c > 0 ? c : undefined };
  }
  return { tab: null, text: raw.trim(), mode: "normal" };
}

/** A label matched against a query: higher `score` is better; `hits` are the matched characters. */
export interface LabelMatch {
  score: number;
  hits: number[];
}

function isBoundary(label: string, i: number): boolean {
  if (i === 0) return true;
  const prev = label[i - 1];
  const char = label[i];
  if ("_-./ :".includes(prev)) return true;
  return char !== char.toLowerCase() && prev === prev.toLowerCase() && prev !== prev.toUpperCase();
}

/**
 * Matches a name the way a symbol palette does: a substring first (a prefix best), then a
 * subsequence that rewards landing on word starts — `upS` finds `usePostitsStore`. `null` when the
 * query doesn't fit at all.
 */
export function matchLabel(query: string, label: string): LabelMatch | null {
  if (!query) return { score: 0, hits: [] };
  const q = query.toLowerCase();
  const l = label.toLowerCase();
  const at = l.indexOf(q);
  if (at >= 0) {
    const hits = Array.from({ length: q.length }, (_, i) => at + i);
    const score = 10_000 - at * 10 - (label.length - q.length) + (at === 0 ? 2_000 : 0) + (isBoundary(label, at) ? 500 : 0);
    return { score, hits };
  }
  // Word starts first — `S` should land on the S of `Store`, not on the s inside `Postits` — and a
  // plain left-to-right pass when that reading runs out of letters.
  const hits = subsequence(label, l, q, true) ?? subsequence(label, l, q, false);
  if (!hits) return null;
  let score = 0;
  hits.forEach((i, k) => {
    const consecutive = k > 0 && hits[k - 1] === i - 1;
    score += 10 + (consecutive ? 15 : 0) + (isBoundary(label, i) ? 40 : 0);
  });
  return { score: score - (label.length - q.length), hits };
}

/** Where each letter of `q` lands in `l`, in order. With `preferBoundary`, a letter that is not the
 *  next one of a run already matching goes to the next word start that has it, when there is one. */
function subsequence(label: string, l: string, q: string, preferBoundary: boolean): number[] | null {
  const hits: number[] = [];
  let from = 0;
  for (const char of q) {
    let at = -1;
    const continues = hits.length > 0 && l[from] === char;
    if (preferBoundary && !continues) {
      for (let i = from; i < l.length; i++) {
        if (l[i] === char && isBoundary(label, i)) {
          at = i;
          break;
        }
      }
    }
    if (at < 0) at = l.indexOf(char, from);
    if (at < 0) return null;
    hits.push(at);
    from = at + 1;
  }
  return hits;
}

/** A label split into runs, matched or not — what a row draws. */
export function highlightRuns(label: string, hits: readonly number[]): { text: string; hit: boolean }[] {
  const marked = new Set(hits);
  const runs: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < label.length; i++) {
    const hit = marked.has(i);
    const last = runs[runs.length - 1];
    if (last && last.hit === hit) last.text += label[i];
    else runs.push({ text: label[i], hit });
  }
  return runs;
}

/** A file row. */
export interface FileResult {
  path: string;
  name: string;
  dir: string;
  /** Matched characters of `name`; empty when the match is in the folders. */
  hits: number[];
  recent: boolean;
  changed: boolean;
}

export function splitPath(path: string): { name: string; dir: string } {
  const cut = path.lastIndexOf("/");
  return cut < 0 ? { name: path, dir: "" } : { name: path.slice(cut + 1), dir: path.slice(0, cut) };
}

/**
 * The files for a query, best first — the quick-open ranking (`fuzzyScore`), a recent file winning a
 * tie, then the shorter path. With no query: the recent files, newest first, then the changed ones.
 */
export function rankFiles(
  paths: readonly string[],
  query: string,
  options: { recent?: readonly string[]; changed?: ReadonlySet<string>; max: number },
): FileResult[] {
  const recent = options.recent ?? [];
  const changed = options.changed ?? new Set<string>();
  const recentRank = new Map(recent.map((path, i) => [path, i]));
  const row = (path: string): FileResult => {
    const { name, dir } = splitPath(path);
    return { path, name, dir, hits: matchLabel(query, name)?.hits ?? [], recent: recentRank.has(path), changed: changed.has(path) };
  };
  const needle = query.trim().toLowerCase();
  if (!needle) {
    const present = new Set(paths);
    const first = recent.filter((path) => present.has(path));
    const seen = new Set(first);
    const then = [...changed].filter((path) => present.has(path) && !seen.has(path)).sort();
    return [...first, ...then].slice(0, options.max).map(row);
  }
  const scored: { path: string; score: number }[] = [];
  for (const path of paths) {
    const score = fuzzyScore(path, needle);
    if (score !== null) scored.push({ path, score });
  }
  scored.sort(
    (a, b) =>
      a.score - b.score ||
      (recentRank.get(a.path) ?? Infinity) - (recentRank.get(b.path) ?? Infinity) ||
      a.path.length - b.path.length,
  );
  return scored.slice(0, options.max).map((s) => row(s.path));
}

/** How the language filter names a file's language — `null` for one it has no chip for. */
const LANGUAGE_BY_EXT: Record<string, string> = {
  ts: "TypeScript", mts: "TypeScript", cts: "TypeScript", tsx: "TSX",
  js: "JavaScript", mjs: "JavaScript", cjs: "JavaScript", jsx: "JSX",
  rs: "Rust", py: "Python", go: "Go", java: "Java", kt: "Kotlin", cs: "C#",
  c: "C/C++", h: "C/C++", cpp: "C/C++", hpp: "C/C++", cc: "C/C++",
  rb: "Ruby", php: "PHP", swift: "Swift", lua: "Lua",
  css: "CSS", scss: "CSS", less: "CSS", html: "HTML", vue: "Vue", svelte: "Svelte",
  json: "JSON", yml: "YAML", yaml: "YAML", toml: "TOML", md: "Markdown", mdx: "Markdown",
  sql: "SQL", sh: "Shell", bash: "Shell", zsh: "Shell",
};

export function languageOf(path: string): string | null {
  const name = splitPath(path).name.toLowerCase();
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return LANGUAGE_BY_EXT[name.slice(dot + 1)] ?? null;
}

/** The languages the repository is mostly written in, most files first — the filter's chips. */
export function topLanguages(paths: readonly string[], max = 8): string[] {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const language = languageOf(path);
    if (language) counts.set(language, (counts.get(language) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([language]) => language);
}

/** Whether a path passes the language filter — everything does when no language is picked. */
export function passesLanguages(path: string, languages: ReadonlySet<string>): boolean {
  if (languages.size === 0) return true;
  const language = languageOf(path);
  return language !== null && languages.has(language);
}

/** One group of the «Todo» tab: its first rows and how many more its own tab holds. */
export interface AllSection<T> {
  tab: Exclude<SearchTab, "all">;
  rows: T[];
  more: number;
}

/** How many rows of each kind the «Todo» tab shows before saying "+N more". */
export const ALL_LIMITS: Record<Exclude<SearchTab, "all">, number> = { files: 4, symbols: 4, text: 3, actions: 3 };

/** The «Todo» tab: each kind's first rows, in a fixed order, empty kinds left out. */
export function groupAll<T>(
  byTab: Record<Exclude<SearchTab, "all">, readonly T[]>,
  limits: Record<Exclude<SearchTab, "all">, number> = ALL_LIMITS,
): AllSection<T>[] {
  const order: Exclude<SearchTab, "all">[] = ["files", "symbols", "text", "actions"];
  return order
    .filter((tab) => byTab[tab].length > 0)
    .map((tab) => ({ tab, rows: byTab[tab].slice(0, limits[tab]), more: Math.max(0, byTab[tab].length - limits[tab]) }));
}

/** The next tab for Tab (or ⇧Tab), wrapping. */
export function cycleTab(tab: SearchTab, step: 1 | -1): SearchTab {
  const i = SEARCH_TABS.indexOf(tab);
  return SEARCH_TABS[(i + step + SEARCH_TABS.length) % SEARCH_TABS.length];
}

/** The lines around `line` (1-based) the preview shows, and the first one's number. */
export function previewWindow(text: string, line: number, radius = 14): { start: number; lines: string[] } {
  const all = text.split(/\r?\n/);
  const target = Math.min(Math.max(1, line), Math.max(1, all.length));
  const start = Math.max(1, target - Math.floor(radius / 2));
  const end = Math.min(all.length, start + radius * 2);
  return { start, lines: all.slice(start - 1, end) };
}

/** The searches run last, newest first — offered when the box is empty. Kept on this machine only. */
const RECENT_KEY = "cf.searchEverywhere.recent.v1";
const RECENT_MAX = 6;

export function loadRecentQueries(): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(RECENT_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((q): q is string => typeof q === "string").slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function rememberQuery(query: string): string[] {
  const q = query.trim();
  const next = q ? [q, ...loadRecentQueries().filter((old) => old !== q)].slice(0, RECENT_MAX) : loadRecentQueries();
  try {
    globalThis.localStorage?.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // A full or unavailable storage only costs the history.
  }
  return next;
}
