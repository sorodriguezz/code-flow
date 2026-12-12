/**
 * The open file's symbols, as the Outline panel and the path bar read them.
 *
 * Monaco hands document symbols over as its own `DocumentSymbol` tree (whichever provider answered:
 * the TypeScript worker or tsserver, a language server, Monaco's own JSON/CSS/HTML). This is the
 * plain shape both readers share, and the pure questions they ask of it — which symbols hold a
 * position, which survive a filter, in what order — kept apart from Monaco so they can be tested.
 */

export interface OutlineSymbol {
  name: string;
  /** Monaco's `languages.SymbolKind` number. */
  kind: number;
  detail: string;
  /** 1-based lines and columns, Monaco's. */
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  /** Where the name itself is — what a jump lands on. */
  nameLine: number;
  nameColumn: number;
  children: OutlineSymbol[];
}

/** The fields of Monaco's `DocumentSymbol` this reads. */
export interface RawDocumentSymbol {
  name: string;
  kind: number;
  detail?: string;
  range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number };
  selectionRange?: { startLineNumber: number; startColumn: number };
  children?: RawDocumentSymbol[];
}

function byPosition(a: OutlineSymbol, b: OutlineSymbol): number {
  return a.startLine - b.startLine || a.startColumn - b.startColumn;
}

/** Monaco's tree as ours, every level in source order. */
export function normalizeSymbols(raw: readonly RawDocumentSymbol[] | null | undefined): OutlineSymbol[] {
  if (!raw) return [];
  return raw
    .map((symbol) => ({
      name: symbol.name,
      kind: symbol.kind,
      detail: symbol.detail ?? "",
      startLine: symbol.range.startLineNumber,
      startColumn: symbol.range.startColumn,
      endLine: symbol.range.endLineNumber,
      endColumn: symbol.range.endColumn,
      nameLine: symbol.selectionRange?.startLineNumber ?? symbol.range.startLineNumber,
      nameColumn: symbol.selectionRange?.startColumn ?? symbol.range.startColumn,
      children: normalizeSymbols(symbol.children),
    }))
    .sort(byPosition);
}

function holds(symbol: OutlineSymbol, line: number, column: number): boolean {
  if (line < symbol.startLine || line > symbol.endLine) return false;
  if (line === symbol.startLine && column < symbol.startColumn) return false;
  if (line === symbol.endLine && column > symbol.endColumn) return false;
  return true;
}

/**
 * The symbols a position is inside, outermost first — the path bar's trail after the file name.
 * Where two siblings both hold it (an overloaded signature and its body), the later one wins: it is
 * the narrower, more recently opened scope.
 */
export function symbolChainAt(tree: readonly OutlineSymbol[], line: number, column: number): OutlineSymbol[] {
  const chain: OutlineSymbol[] = [];
  let level = tree;
  for (;;) {
    let found: OutlineSymbol | null = null;
    for (const symbol of level) if (holds(symbol, line, column)) found = symbol;
    if (!found) return chain;
    chain.push(found);
    level = found.children;
  }
}

/** Lower-cased and accent-stripped, so "usu" finds "Usuario" and "accion" finds "acción". */
function fold(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/**
 * What a typed filter leaves: every symbol whose name holds the text, with the parents that lead to
 * it — a method found without its class would be a name with no address.
 */
export function filterOutline(tree: readonly OutlineSymbol[], query: string): OutlineSymbol[] {
  const needle = fold(query.trim());
  if (!needle) return [...tree];
  const out: OutlineSymbol[] = [];
  for (const symbol of tree) {
    if (fold(symbol.name).includes(needle)) {
      out.push(symbol);
      continue;
    }
    const children = filterOutline(symbol.children, query);
    if (children.length > 0) out.push({ ...symbol, children });
  }
  return out;
}

/** The tree in source order, or alphabetically at every level. */
export function sortOutline(tree: readonly OutlineSymbol[], mode: "position" | "name"): OutlineSymbol[] {
  const sorted = [...tree].sort(
    mode === "name" ? (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || byPosition(a, b) : byPosition,
  );
  return sorted.map((symbol) => ({ ...symbol, children: sortOutline(symbol.children, mode) }));
}

/** Every symbol, depth-first, with its depth — the rows of the panel. */
export function flattenOutline(tree: readonly OutlineSymbol[], depth = 0): { symbol: OutlineSymbol; depth: number }[] {
  return tree.flatMap((symbol) => [{ symbol, depth }, ...flattenOutline(symbol.children, depth + 1)]);
}

/** The siblings of the symbol at `index` in a chain: the menu a crumb opens. */
export function siblingsAt(tree: readonly OutlineSymbol[], chain: readonly OutlineSymbol[], index: number): OutlineSymbol[] {
  return index === 0 ? [...tree] : [...chain[index - 1].children];
}

/** Same symbol in two fetches of the same file: the tree is rebuilt on every edit, so identity is
 *  by what it is and where it starts. */
export function sameSymbol(a: OutlineSymbol | undefined, b: OutlineSymbol | undefined): boolean {
  return !!a && !!b && a.name === b.name && a.kind === b.kind && a.startLine === b.startLine;
}

export type SymbolTone = "type" | "function" | "variable" | "member" | "module" | "other";

/** A one- or two-character mark per kind, and the colour family it is drawn in. */
export function kindGlyph(kind: number): { glyph: string; tone: SymbolTone } {
  switch (kind) {
    case 4: // Class
    case 22: // Struct
      return { glyph: "C", tone: "type" };
    case 10: // Interface
      return { glyph: "I", tone: "type" };
    case 9: // Enum
      return { glyph: "E", tone: "type" };
    case 25: // TypeParameter
      return { glyph: "T", tone: "type" };
    case 5: // Method
    case 8: // Constructor
    case 11: // Function
    case 24: // Operator
      return { glyph: "ƒ", tone: "function" };
    case 6: // Property
    case 7: // Field
    case 21: // EnumMember
    case 19: // Key
    case 23: // Event
      return { glyph: "·", tone: "member" };
    case 12: // Variable
    case 13: // Constant
    case 17: // Array
    case 18: // Object
      return { glyph: "v", tone: "variable" };
    case 0: // File
    case 1: // Module
    case 2: // Namespace
    case 3: // Package
      return { glyph: "{}", tone: "module" };
    default:
      return { glyph: "·", tone: "other" };
  }
}

/** The ink a kind's mark is drawn in, from the app's own tokens. */
export function toneColor(tone: SymbolTone): string {
  switch (tone) {
    case "type":
      return "var(--cf-warning)";
    case "function":
      return "var(--cf-accent)";
    case "variable":
      return "var(--cf-success)";
    default:
      return "var(--cf-text-muted)";
  }
}
