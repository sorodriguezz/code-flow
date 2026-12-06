/**
 * «Preguntar al chat» from around the app: what each place leaves in the composer. Pure text —
 * the callers hand it to `askInRepoChat` / `askInWorkspaceChat`, which never send it: the user
 * reads what is about to leave, finishes the question and sends it.
 *
 * What goes in is what the user is looking at and nothing behind it: a file by its mention (the
 * engine reads it, nothing is copied), a log's last lines, a result's first rows, a response's
 * status and body. Never a connection's host or credentials, a request's headers or the query
 * string of its address — that is where keys live.
 */

/** How much of a log, a response body or a result rides a question. A draft is for pointing at
 *  something, not for carrying it whole. */
export const ASK_TEXT_CHARS = 6_000;
export const ASK_RESULT_ROWS = 20;
/** One cell of a result, cut: a JSON column would otherwise be the whole draft. */
const ASK_CELL_CHARS = 120;

/** The end of `text` — where a log says what went wrong — cut on a line and marked as cut. */
export function tailOf(text: string, limit = ASK_TEXT_CHARS): string {
  const clean = text.replace(/\r\n/g, "\n").trimEnd();
  if (clean.length <= limit) return clean;
  const cut = clean.slice(clean.length - limit);
  const line = cut.indexOf("\n");
  return `…\n${line >= 0 && line < cut.length - 1 ? cut.slice(line + 1) : cut}`;
}

/** The start of `text`, marked as cut — a response body, where the shape is at the top. */
export function headOf(text: string, limit = ASK_TEXT_CHARS): string {
  const clean = text.replace(/\r\n/g, "\n").trim();
  return clean.length <= limit ? clean : `${clean.slice(0, limit)}\n…`;
}

/** A fence long enough that the text inside cannot close it. */
function fenced(text: string, language = ""): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${text}\n${fence}`;
}

/** `@path` for each file or folder, as the repository chat's mentions read them. */
export function mentionPaths(paths: readonly string[]): string {
  return paths.map((path) => `@${path}`).join(" ");
}

/** `question` over the last lines of a log, named by `what` («el servicio api», «el contenedor db»). */
export function askAboutLog(question: string, text: string): string {
  const tail = tailOf(text);
  return tail ? `${question}\n\n${fenced(tail)}\n` : `${question}\n`;
}

/** An address without what does not belong in a question: its user and password, its query string
 *  and its fragment. Text that is not an address is returned as it is. */
export function addressWithoutSecrets(url: string): string {
  const trimmed = url.trim();
  try {
    const parsed = new URL(trimmed);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    // Not absolute (a template like `{{base}}/orders?key=…`): cut by hand.
    return trimmed.split(/[?#]/)[0].replace(/\/\/[^/@]*@/, "//");
  }
}

/** A response of the API client: what was asked for, how it answered and the start of its body. */
export function askAboutResponse(question: string, response: { method: string; url: string; status: number | string; body: string }): string {
  const head = `${response.method.toUpperCase()} ${addressWithoutSecrets(response.url)} → ${response.status}`;
  const body = headOf(response.body);
  return body ? `${question}\n\n${head}\n${fenced(body)}\n` : `${question}\n\n${head}\n`;
}

function cell(value: unknown): string {
  const text = value === null || value === undefined ? "NULL" : typeof value === "object" ? JSON.stringify(value) : String(value);
  const flat = text.replace(/\s+/g, " ").replace(/\|/g, "\\|");
  return flat.length > ASK_CELL_CHARS ? `${flat.slice(0, ASK_CELL_CHARS)}…` : flat;
}

/**
 * A database result as a question: the statement and the first rows as a table. Not the
 * connection — its name, its host, its user — which a model is never told.
 */
export function askAboutResult(
  question: string,
  result: { sql: string; columns: readonly string[]; rows: readonly (readonly unknown[])[] },
  more: (hidden: number) => string,
): string {
  const parts = [question];
  if (result.sql.trim()) parts.push(fenced(headOf(result.sql, 2_000), "sql"));
  if (result.columns.length > 0) {
    const shown = result.rows.slice(0, ASK_RESULT_ROWS);
    const lines = [
      `| ${result.columns.map(cell).join(" | ")} |`,
      `| ${result.columns.map(() => "---").join(" | ")} |`,
      ...shown.map((row) => `| ${result.columns.map((_, i) => cell(row[i])).join(" | ")} |`),
    ];
    if (result.rows.length > shown.length) lines.push(more(result.rows.length - shown.length));
    parts.push(lines.join("\n"));
  }
  return `${parts.join("\n\n")}\n`;
}

/** A note, cited the way Notas links one: the turn reads it under the notes' own rules, so a note
 *  of a «solo local» notebook never reaches a cloud engine through this. */
export function askAboutNote(question: string, title: string): string {
  const clean = title.replace(/[[\]\n]/g, " ").trim();
  return clean ? `${question} [[${clean}]] ` : `${question} `;
}
