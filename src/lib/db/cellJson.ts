/** Past this a value is shown as it came: re-serialising it would block the window. */
const JSON_FORMAT_LIMIT = 2_000_000;

/** A number JavaScript can't hold: formatting through `JSON.parse` would silently change it. */
const LOSSY_NUMBER = /[-:[,\s](?:\d{16,}|\d+\.\d{16,}|\d+(?:\.\d+)?[eE][+-]?\d{3,})/;

function looksLikeJson(value: string): boolean {
  return /^\s*[[{]/.test(value);
}

function parses(value: string): boolean {
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

/** The indented form of a value that is JSON, or `null` when it isn't or already looks like that. */
export function prettyJson(value: string | null): string | null {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.length > JSON_FORMAT_LIMIT || !looksLikeJson(trimmed) || !parses(trimmed)) return null;
  if (LOSSY_NUMBER.test(trimmed)) return null;
  const indented = JSON.stringify(JSON.parse(trimmed), null, 2);
  return indented === value ? null : indented;
}

/**
 * Whether a value being edited has to be JSON, and is.
 *
 * It has to be on a JSON column, and where it already was JSON — a document kept in a text column.
 * `null` for everything else: a text that merely opens with a bracket is allowed to.
 */
export function checkJson(draft: string, type: string | undefined, original: string | null): "ok" | "broken" | null {
  const typed = /^jsonb?$/i.test((type ?? "").trim());
  const was = original !== null && looksLikeJson(original) && original.length <= JSON_FORMAT_LIMIT && parses(original);
  if (!typed && !was) return null;
  return parses(draft) ? "ok" : "broken";
}
