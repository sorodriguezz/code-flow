/**
 * Messages the model read in the middle of a turn (`src-tauri/src/steer.rs`), as they live in a
 * stored question: joined to it behind {@link STEER_MARK}, in the order they were read. An HTML
 * comment, so a transcript shown anywhere that does not know about it (an export, another engine
 * reading the history) shows nothing odd.
 */
export const STEER_MARK = "\n\n<!-- cf:steer -->\n\n";

/** The question as it was first asked, and what was added to it while the model answered. */
export function splitSteers(content: string): { question: string; steers: string[] } {
  if (!content.includes(STEER_MARK)) return { question: content, steers: [] };
  const [question, ...steers] = content.split(STEER_MARK);
  return { question, steers: steers.map((s) => s.trim()).filter((s) => s.length > 0) };
}

/** `content` with one more message the model read. */
export function appendSteer(content: string, text: string): string {
  return `${content}${STEER_MARK}${text.trim()}`;
}

/** The whole question as plain text — what goes back in the box to edit, or to the clipboard. */
export function flattenSteers(content: string): string {
  return content.split(STEER_MARK).join("\n\n");
}
