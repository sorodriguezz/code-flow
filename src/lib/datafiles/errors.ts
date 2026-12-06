import type { TranslationKey } from "../i18n/translations";

/**
 * What a failed run says, split into the part the window words itself and the part it shows as
 * it came.
 *
 * The backend marks the errors it knows the meaning of with a code on a line of its own
 * (`datafiles:read-only`, then the sentence in English) — the shape the driver download uses for
 * "files missing". Everything else is DuckDB's own message, which is shown as written: it names
 * the line and the column, and rewording it would only lose that.
 */
export interface DataFileError {
  /** The code after `datafiles:`, or `null` for an error nobody marked. */
  code: string | null;
  /** The sentence for a known code, as a translation key. */
  message: TranslationKey | null;
  /** DuckDB's own words, when there are any worth showing under the sentence. */
  detail: string;
}

const MESSAGES: Record<string, TranslationKey> = {
  empty: "datafiles.error.empty",
  "one-statement": "datafiles.error.oneStatement",
  "read-only": "datafiles.error.readOnly",
  extensions: "datafiles.error.extensions",
  "too-long": "datafiles.error.tooLong",
  outside: "datafiles.error.outside",
  cancelled: "datafiles.error.cancelled",
  timeout: "datafiles.error.timeout",
  "no-engine": "datafiles.error.noEngine",
  "no-data-files": "datafiles.error.noDataFiles",
  "not-a-data-file": "datafiles.error.notADataFile",
};

/** Codes whose English sentence adds nothing to the translated one. `outside` is the exception:
 *  what follows it is DuckDB naming the file it would not open. */
const KEEPS_DETAIL = new Set(["outside"]);

export function readDataFileError(raw: unknown): DataFileError {
  const text = typeof raw === "string" ? raw : raw instanceof Error ? raw.message : String(raw);
  const match = /^datafiles:([a-z-]+)(?:\n|$)/.exec(text);
  if (!match) return { code: null, message: null, detail: text.trim() };
  const code = match[1];
  const rest = text.slice(match[0].length).trim();
  const message = MESSAGES[code] ?? null;
  return { code, message, detail: message === null || KEEPS_DETAIL.has(code) ? rest : "" };
}

/** A stopped run is not a failure to show: the user pressed Stop. */
export function wasCancelled(raw: unknown): boolean {
  return readDataFileError(raw).code === "cancelled";
}
