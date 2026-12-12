import { chosenLines, type ConflictBlock, type ConflictChoice } from "./conflictMarkers";

/**
 * A conflict resolved *in the open file*, as one edit on its model.
 *
 * The three-way editor rewrites the whole text (`resolveBlock`); in the editor that would throw away
 * the caret, the scroll and every undo step before it. Here the block is replaced by a single range
 * edit, which goes on the model's undo stack like any typing — ⌘Z puts the markers back.
 *
 * Lines are 1-based, Monaco's. `endColumn: "end"` stands for the last column of `endLine`, which
 * only the model can say.
 */
export interface ConflictEdit {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number | "end";
  text: string;
}

/**
 * The edit that replaces `block` with `choice` in a model of `lineCount` lines.
 *
 * With a line after the block the range ends at the start of that line, so the block's own line
 * breaks go with it and the chosen lines bring theirs. A block that runs to the last line has no
 * line after it: the range ends at the end of its last line instead, and when nothing is kept the
 * line break *before* it is taken too — otherwise the file would gain an empty last line.
 */
export function conflictEdit(lineCount: number, block: ConflictBlock, choice: ConflictChoice, eol: string): ConflictEdit {
  const chosen = chosenLines(block, choice);
  const first = block.startLine + 1;
  const last = block.endLine + 1;
  if (last < lineCount) {
    return { startLine: first, startColumn: 1, endLine: last + 1, endColumn: 1, text: chosen.length ? chosen.join(eol) + eol : "" };
  }
  if (chosen.length) return { startLine: first, startColumn: 1, endLine: last, endColumn: "end", text: chosen.join(eol) };
  if (first > 1) return { startLine: first - 1, startColumn: Number.MAX_SAFE_INTEGER, endLine: last, endColumn: "end", text: "" };
  return { startLine: 1, startColumn: 1, endLine: last, endColumn: "end", text: "" };
}

/** Applies a `ConflictEdit` to plain text — what the tests check the edit against `resolveBlock` with. */
export function applyConflictEdit(text: string, edit: ConflictEdit): string {
  const lines = text.split(/\r?\n/);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const offset = (line: number, column: number | "end") => {
    let at = 0;
    for (let i = 0; i < line - 1; i += 1) at += lines[i].length + eol.length;
    const width = lines[line - 1]?.length ?? 0;
    return at + (column === "end" ? width : Math.min(column - 1, width));
  };
  return text.slice(0, offset(edit.startLine, edit.startColumn)) + edit.text + text.slice(offset(edit.endLine, edit.endColumn));
}
