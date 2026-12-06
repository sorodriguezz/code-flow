/**
 * The palette's «Contenido» rows: the things of the workspace found by name — notes, meetings,
 * designs, diagrams, stories, tickets, chats, plans — over the same search Hilo's picker uses
 * (`links_search`), opened the way a reference is opened anywhere (`openCard`).
 *
 * Until 3.0 the palette found places and commands only: a note was reached by opening Notas and
 * searching there, a design by opening Diseño. What the search may show is decided in Rust, by the
 * one door every reference goes through (`links::describe`): the active workspace's, nothing in
 * the bin.
 */
import type { LinkCard } from "../types/links";
import type { TranslationKey } from "./i18n/translations";
import { KIND_ICON, KIND_LABEL, titleOf } from "./links/labels";
import type { PaletteItem } from "./paletteItems";

/** A single letter matches half the workspace; the search waits for two. */
export const CONTENT_MIN_QUERY = 2;
/** How long typing has to pause before the search is asked. */
export const CONTENT_DEBOUNCE_MS = 140;
/** Few of each kind, so one kind with many hits does not bury the others. */
const PER_KIND = 4;
const TOTAL = 16;

type Translate = (key: TranslationKey) => string;

/** The rows for what a search found, in the order it found them: a few of each kind. */
export function contentItems(cards: readonly LinkCard[], t: Translate): PaletteItem[] {
  const taken = new Map<string, number>();
  const items: PaletteItem[] = [];
  for (const card of cards) {
    if (items.length >= TOTAL) break;
    const count = taken.get(card.kind) ?? 0;
    if (count >= PER_KIND) continue;
    taken.set(card.kind, count + 1);
    items.push({
      key: `content:${card.ref}`,
      icon: KIND_ICON[card.kind],
      label: titleOf(card, t) || card.ref,
      hint: [t(KIND_LABEL[card.kind]), card.subtitle].filter(Boolean).join(" · "),
      group: "content",
      onSelect: () => {
        // Imported where it is used: opening a reference reaches into the stores of every app.
        void import("./links/openRef").then(({ openCard }) => openCard(card));
      },
    });
  }
  return items;
}
