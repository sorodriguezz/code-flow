import type { SentTotal } from "./tauri/commands";

/** One kind of block (`ai_sent::Block`), summed over every engine and feature. */
export interface SentKindRow {
  kind: string;
  /** Runs that sent a block of this kind. */
  runs: number;
  chars: number;
  /** What was not sent again because the engine's session already held it. */
  heldChars: number;
}

export interface SentBreakdown {
  /** What the app put around the questions, heaviest first. The question itself is not a row. */
  rows: SentKindRow[];
  added: number;
  /** What the person wrote: the measure the rest is read against. */
  question: number;
  held: number;
  /** `held` as a share of what would have gone out without sessions, 0–100. */
  heldShare: number;
}

/**
 * The daily totals (`ai_sent_stats`) as the usage screen shows them: by kind of block, because the
 * kind is what a setting changes — a context, the rules, the memories — and the engine and the
 * feature are already told apart by the spend above.
 */
export function sentBreakdown(totals: SentTotal[]): SentBreakdown {
  const byKind = new Map<string, SentKindRow>();
  let question = 0;
  for (const total of totals) {
    if (total.kind === "question") {
      question += total.chars;
      continue;
    }
    const row = byKind.get(total.kind) ?? { kind: total.kind, runs: 0, chars: 0, heldChars: 0 };
    row.runs += total.runs;
    row.chars += total.chars;
    row.heldChars += total.heldChars;
    byKind.set(total.kind, row);
  }
  const rows = [...byKind.values()].filter((row) => row.chars > 0 || row.heldChars > 0).sort((a, b) => b.chars - a.chars || b.heldChars - a.heldChars);
  const added = rows.reduce((sum, row) => sum + row.chars, 0);
  const held = rows.reduce((sum, row) => sum + row.heldChars, 0);
  return { rows, added, question, held, heldShare: added + held > 0 ? Math.round((held / (added + held)) * 100) : 0 };
}

/** The days `ai_sent_stats` is asked for a window of `hours`: its totals are kept per day. */
export function sentDays(hours: number): number {
  return Math.max(1, Math.ceil(hours / 24));
}
