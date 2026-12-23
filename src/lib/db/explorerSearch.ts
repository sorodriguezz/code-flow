/** The parts a search looks through, in the order they are listed. */
export type SearchSection = "connections" | "tables" | "columns" | "routines";

export interface Searchable {
  /** The text that is matched and highlighted. */
  text: string;
}

/** Where a match starts, or -1. The name as typed: letters in order would match half the catalog. */
export function matchAt(text: string, query: string): number {
  return text.toLowerCase().indexOf(query.trim().toLowerCase());
}

/**
 * The entries that contain the query — whole names first, then the ones that begin with it, then
 * the rest, each in alphabetical order — cut to `limit`, with how many there were in all.
 */
export function rankMatches<T extends Searchable>(items: readonly T[], query: string, limit: number): { items: T[]; total: number } {
  const needle = query.trim().toLowerCase();
  if (!needle) return { items: [], total: 0 };
  const hits: { item: T; rank: number }[] = [];
  for (const item of items) {
    const at = matchAt(item.text, needle);
    if (at < 0) continue;
    hits.push({ item, rank: item.text.length === needle.length ? 0 : at === 0 ? 1 : /[_\s.-]/.test(item.text[at - 1]) ? 2 : 3 });
  }
  hits.sort((a, b) => a.rank - b.rank || a.item.text.localeCompare(b.item.text));
  return { items: hits.slice(0, limit).map((hit) => hit.item), total: hits.length };
}
