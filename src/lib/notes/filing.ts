/**
 * Where a dated note is filed: a book per month inside the book it belongs to — «Reuniones ›
 * Noviembre 2026» — the way the user had been arranging them by hand (2026-11-25).
 *
 * Pure: the store does the creating and the moving (`notesStore.monthBook`, `organizeBookByMonth`).
 */

type Language = "es" | "en";

interface BookLike {
  id: string;
  parent_id: string | null;
  name: string;
  sort_order: number;
}

interface NoteLike {
  id: string;
  book_id: string | null;
  created_at: string;
}

const same = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/** «Noviembre 2026» / «November 2026»: the month spelled out and capitalised, then the year. */
export function monthBookName(date: Date, language: Language): string {
  const month = date.toLocaleDateString(language === "en" ? "en-US" : "es-ES", { month: "long" });
  return `${month.charAt(0).toLocaleUpperCase()}${month.slice(1)} ${date.getFullYear()}`;
}

/** The book of `date`'s month inside `parentId`, when there is one — by its name in either
 *  language, so a workspace whose language changed does not get a second book for the same month. */
export function findMonthBook<B extends BookLike>(books: B[], parentId: string, date: Date): B | undefined {
  const names = [monthBookName(date, "es"), monthBookName(date, "en")];
  return books.find((book) => book.parent_id === parentId && names.some((name) => same(book.name, name)));
}

/** «Lunes 15» / «Monday 15»: the day's book inside its month's — a day of meetings in one place. */
export function dayBookName(date: Date, language: Language): string {
  const weekday = date.toLocaleDateString(language === "en" ? "en-US" : "es-ES", { weekday: "long" });
  return `${weekday.charAt(0).toLocaleUpperCase()}${weekday.slice(1)} ${date.getDate()}`;
}

/** The book of `date`'s day inside `parentId` (a month's book), in either language. */
export function findDayBook<B extends BookLike>(books: B[], parentId: string, date: Date): B | undefined {
  const names = [dayBookName(date, "es"), dayBookName(date, "en")];
  return books.find((book) => book.parent_id === parentId && names.some((name) => same(book.name, name)));
}

/**
 * The book new meetings go to: the root book called «Reuniones» — or «Meetings», whichever language
 * made it. Always that one, never a book that merely holds meetings: a «Daily» the user keeps for
 * something else is left alone (2026-12-15). `undefined` when there is none — the caller makes it.
 */
export function meetingsHome<B extends BookLike>(books: B[], names: readonly string[]): B | undefined {
  return books.find((book) => !book.parent_id && names.some((name) => same(book.name, name)));
}

/**
 * What «Organizar por mes» does to a book: the notes sitting directly in it, grouped by the month
 * they were written, oldest month first. Notes already inside a book of it are left where they are.
 */
export function monthGroups(notes: NoteLike[], bookId: string, language: Language): { name: string; date: Date; noteIds: string[] }[] {
  const groups = new Map<string, { name: string; date: Date; noteIds: string[] }>();
  for (const note of notes) {
    if (note.book_id !== bookId) continue;
    const date = new Date(note.created_at);
    if (Number.isNaN(date.getTime())) continue;
    const key = `${date.getFullYear()}-${String(date.getMonth()).padStart(2, "0")}`;
    const group = groups.get(key) ?? { name: monthBookName(date, language), date, noteIds: [] };
    group.noteIds.push(note.id);
    groups.set(key, group);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, group]) => group);
}
