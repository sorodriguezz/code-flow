import {
  defaultAuth,
  defaultRequestSpec,
  type ApiAssertion,
  type ApiProtocol,
  type ApiRequestSpec,
  type ApiVariable,
  type AuthConfig,
  type ImportedCollection,
  type ImportedItem,
  type ImportFormat,
  type ImportOptions,
  type ImportResult,
  type JwtAlgorithm,
  type KeyValue,
  type OAuth2GrantType,
  type RawLanguage,
  type SavedExample,
} from "../../types/api";
import { bruToAssertion } from "./bruno";
import { importDatadog, looksLikeDatadog } from "./datadog";
import type { NativeExport } from "./exporters";

/**
 * Readers for every format a user is likely to paste or drop on the import panel.
 *
 * Two rules hold across all of them:
 *
 * 1. **Nothing throws.** A half-parsed collection is useful; an exception is not. Anything that
 *    can't be mapped lands in `warnings` and the rest of the tree still comes through. That is
 *    what makes "paste whatever Chrome DevTools gave you" a viable interaction.
 * 2. **`{{var}}` is opaque.** No importer interpolates, decodes or re-encodes a value that could
 *    hold a template — a URL-decoded `{{token}}` stops being a variable reference.
 */

// ---------------------------------------------------------------------------
// Small shared helpers
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

function isObj(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function objs(v: unknown): Json[] {
  return arr(v).filter(isObj);
}

function str(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return "";
}

function num(v: unknown, fallback: number): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function parseJsonSafe(text: string): unknown {
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Non-string values become JSON so an example never renders as `[object Object]`. */
function scalarText(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

function kv(key: string, value: string, extra: Partial<KeyValue> = {}): KeyValue {
  return {
    id: crypto.randomUUID(),
    key,
    value,
    description: "",
    enabled: true,
    type: "text",
    ...extra,
  };
}

function variable(key: string, value: string, extra: Partial<ApiVariable> = {}): ApiVariable {
  return {
    id: crypto.randomUUID(),
    key,
    initialValue: value,
    currentValue: value,
    secret: false,
    enabled: true,
    description: "",
    ...extra,
  };
}

function decodeSafe(v: string): string {
  try {
    return decodeURIComponent(v.replace(/\+/g, " "));
  } catch {
    return v;
  }
}

/**
 * Query strings live in `params`, never in `url` — the resolver folds them back in on send, so
 * keeping both would double every parameter. Values stay percent-encoded exactly as written.
 */
function splitQuery(rawUrl: string): { url: string; params: KeyValue[] } {
  const hashAt = rawUrl.indexOf("#");
  const fragment = hashAt >= 0 ? rawUrl.slice(hashAt) : "";
  const withoutHash = hashAt >= 0 ? rawUrl.slice(0, hashAt) : rawUrl;
  const qAt = withoutHash.indexOf("?");
  if (qAt < 0) return { url: withoutHash + fragment, params: [] };
  const params = withoutHash
    .slice(qAt + 1)
    .split("&")
    .filter((p) => p.length > 0)
    .map((pair) => {
      const eq = pair.indexOf("=");
      return eq < 0 ? kv(pair, "") : kv(pair.slice(0, eq), pair.slice(eq + 1));
    });
  return { url: withoutHash.slice(0, qAt) + fragment, params };
}

function headerValue(headers: KeyValue[], name: string): string {
  const lower = name.toLowerCase();
  return headers.find((h) => h.key.toLowerCase() === lower)?.value ?? "";
}

function languageFor(contentType: string, sample: string): RawLanguage {
  const ct = contentType.toLowerCase();
  if (ct.includes("json")) return "json";
  if (ct.includes("xml")) return "xml";
  if (ct.includes("html")) return "html";
  if (ct.includes("javascript")) return "javascript";
  if (ct.includes("text/")) return "text";
  const head = sample.trimStart();
  if ((head.startsWith("{") || head.startsWith("[")) && parseJsonSafe(sample) !== undefined) {
    return "json";
  }
  if (head.startsWith("<")) return "xml";
  return "text";
}

/** `a=1&b=2` shaped payloads, which curl and HAR both leave as an opaque string. */
function looksLikeFormBody(text: string): boolean {
  return /^[^=&\s]+=[^&]*(?:&[^=&\s]+=[^&]*)*$/.test(text.trim()) && text.includes("=");
}

function formRows(text: string): KeyValue[] {
  return text
    .split("&")
    .filter((p) => p.length > 0)
    .map((pair) => {
      const eq = pair.indexOf("=");
      return eq < 0 ? kv(pair, "") : kv(pair.slice(0, eq), pair.slice(eq + 1));
    });
}

/** Percent-encodes a value while leaving `{{template}}` spans intact. */
function encodePreservingVars(value: string): string {
  return value
    .split(/(\{\{[^}]*\}\})/g)
    .map((segment) => (segment.startsWith("{{") ? segment : encodeURIComponent(segment)))
    .join("");
}

function requestItem(name: string, spec: ApiRequestSpec): ImportedItem {
  return { kind: "request", name, spec };
}

function emptyCollection(name: string): ImportedCollection {
  return {
    name,
    description: "",
    auth: null,
    variables: [],
    preScript: "",
    postScript: "",
    items: [],
  };
}

function nameFromUrl(method: string, url: string): string {
  const withoutQuery = url.split("?")[0];
  const path = withoutQuery.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*/, "");
  return `${method} ${path || withoutQuery || "/"}`.trim();
}

function hostOf(url: string): string {
  const match = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)/.exec(url);
  return match ? match[1] : "";
}

// ---------------------------------------------------------------------------
// Format detection
// ---------------------------------------------------------------------------

/**
 * Sniffs the format from structure alone — never from a filename, and never by attempting a full
 * parse. A wrong guess sends the user's collection through the wrong mapper and produces silent
 * nonsense, so anything ambiguous returns `null` and the UI asks.
 */
export function detectFormat(text: string): ImportFormat | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (looksLikeCurl(trimmed)) return "curl";
  if (looksLikeBru(trimmed)) return "bruno";
  if (looksLikeHttpFile(trimmed)) return "http";

  const doc = parseJsonSafe(trimmed);
  if (looksLikeDatadog(doc)) return "datadog";
  if (!isObj(doc)) {
    // A YAML spec is still recognizably OpenAPI; `importAny` explains why it can't read it.
    if (/^\s*(?:openapi|swagger)\s*:\s*["']?\d/m.test(trimmed)) return "openapi";
    if (/^\s*type\s*:\s*["']?(?:collection|spec|environment)\.insomnia\.rest\/5/m.test(trimmed)) return "insomnia";
    if (looksLikeOpenCollectionYaml(trimmed)) return "bruno";
    return null;
  }

  if (str(doc.format) === "codeflow-api") return "codeflow";
  if (typeof doc.opencollection === "string" || isObj(doc.opencollection)) return "bruno";
  if (isObj(doc.log) && Array.isArray(doc.log.entries)) return "har";
  if (str(doc._type) === "export" && Array.isArray(doc.resources)) return "insomnia";
  if (str(doc.type).includes("insomnia.rest/5")) return "insomnia";
  if (
    isObj(doc.brunoConfig) ||
    (Array.isArray(doc.items) &&
      objs(doc.items).some((item) => ["http-request", "graphql-request", "folder"].includes(str(item.type))))
  ) {
    return "bruno";
  }
  if (typeof doc.openapi === "string" || typeof doc.swagger === "string") return "openapi";

  const info = isObj(doc.info) ? doc.info : null;
  if (info && /schema\.getpostman\.com|collection\/v2/.test(str(info.schema))) return "postman";
  if (Array.isArray(doc.values) && ("_postman_variable_scope" in doc || typeof doc.name === "string")) {
    return "postman";
  }
  if (info && Array.isArray(doc.item)) return "postman";
  if (info && isObj(doc.paths)) return "openapi";
  return null;
}

/**
 * Bruno 3's YAML ("OpenCollection") files: a whole collection (`opencollection:` on top) or one
 * request/folder, which opens with an `info:` block naming it and its `type`.
 */
function looksLikeOpenCollectionYaml(text: string): boolean {
  if (/^opencollection\s*:/m.test(text)) return true;
  return /^info\s*:\s*\r?\n(?:[ \t]+[^\n]*\r?\n)*?[ \t]+type\s*:\s*["']?(?:http|graphql|folder|grpc|ws)["']?\s*$/m.test(text);
}

/** A `.bru` request file: a `meta` block and an HTTP method block, each opening a line. */
function looksLikeBru(text: string): boolean {
  return /^meta\s*\{\s*$/m.test(text) && /^(?:get|post|put|delete|patch|options|head|connect|trace)\s*\{\s*$/m.test(text);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Async only because of the YAML fallback — see `parseDocument`. Everything downstream of it is
 * still ordinary synchronous work, so a JSON document resolves on the first microtask; nothing here
 * waits on I/O. Callers that awaited a file read already were unaffected; the one that runs on a
 * keystroke debounce (`ImportModal`) has to guard against an out-of-order resolve, and does.
 */
export async function importAny(text: string, options: ImportOptions = {}): Promise<ImportResult> {
  const warnings: string[] = [];
  const format = detectFormat(text);
  const result = await runImport(text, format, warnings, options);
  // The same unmapped construct usually repeats once per request; one line per distinct problem
  // is a report, one per occurrence is a wall.
  result.warnings = [...new Set(result.warnings)];
  return result;
}

/**
 * JSON first, YAML second.
 *
 * YAML is a superset of JSON, so `parseYaml` alone would read both — but it is an order of
 * magnitude slower, and the documents that arrive here are routinely several megabytes and get
 * re-parsed on a keystroke debounce. The fast path stays the common one.
 *
 * The `yaml` package is also ~40 kB of the API chunk that a Postman/HAR/Insomnia/cURL/JSON-OpenAPI
 * import never touches, so it is imported *inside* the fallback — after the JSON fast path has
 * already returned. That is the whole reason this function (and `runImport`, and `importAny`) are
 * async; nothing else in the import pipeline awaits anything. `detectFormat` deliberately stays
 * synchronous: it only regex-sniffs YAML, never parses it, and it runs on every keystroke.
 */
async function parseDocument(text: string): Promise<unknown> {
  const json = parseJsonSafe(text);
  if (json !== undefined) return json;
  try {
    const { parse: parseYaml } = await import("yaml");
    return parseYaml(text, { maxAliasCount: 1000 });
  } catch {
    return undefined;
  }
}

async function runImport(
  text: string,
  format: ImportFormat | null,
  warnings: string[],
  options: ImportOptions,
): Promise<ImportResult> {
  const empty = (f: ImportFormat): ImportResult => ({
    format: f,
    collections: [],
    environments: [],
    warnings,
  });

  if (format === "curl") return importCurl(text, warnings);
  if (format === "http") return importHttpFile(text, warnings);
  if (format === null) {
    if (/["']?(?:apidogProject|apifoxProject)["']?\s*:/.test(text.slice(0, 2000))) {
      warnings.push(
        "This is Apidog's own project format. Export it from Apidog as OpenAPI (JSON or YAML) or Postman Collection and import that file instead.",
      );
      return empty("codeflow");
    }
    warnings.push(
      "Unrecognized format — expected a Postman, OpenAPI/Swagger, HAR, Insomnia, Bruno, Datadog or CodeFlow export, or a cURL command.",
    );
    return empty("codeflow");
  }
  // One `.bru` file, pasted or opened on its own. It is neither JSON nor YAML, so it never reaches
  // the document parser below.
  if (format === "bruno" && looksLikeBru(text.trim())) {
    const single = importBrunoFolder([{ path: "request.bru", text }]);
    warnings.push(...single.warnings);
    return { ...single, warnings };
  }

  const doc = await parseDocument(text);
  // Its list comes wrapped or as a bare array, which the check below would turn away.
  if (format === "datadog") {
    try {
      return importDatadog(doc, warnings);
    } catch (e) {
      warnings.push(`Import stopped early: ${e instanceof Error ? e.message : String(e)}`);
      return empty(format);
    }
  }
  if (!isObj(doc)) {
    warnings.push("The document isn't valid JSON or YAML.");
    return empty(format);
  }

  try {
    switch (format) {
      case "postman":
        return importPostman(doc, warnings);
      case "openapi":
        return importOpenApi(doc, warnings, options);
      case "har":
        return importHar(doc, warnings);
      case "insomnia":
        return importInsomnia(doc, warnings);
      case "bruno":
        if (typeof doc.opencollection === "string" || isObj(doc.opencollection)) {
          return importOpenCollectionDoc(doc, warnings);
        }
        if (isObj(doc.info) && !Array.isArray(doc.items)) return importOpenCollectionRequest(doc, warnings);
        return importBrunoJson(doc, warnings);
      case "codeflow":
        return importNative(doc, warnings);
    }
  } catch (e) {
    // A defect in a mapper must not cost the user the whole import dialog.
    warnings.push(`Import stopped early: ${e instanceof Error ? e.message : String(e)}`);
    return empty(format);
  }
}

// ---------------------------------------------------------------------------
// cURL
// ---------------------------------------------------------------------------

const CURL_WORD = /^(?:[\w.\\/-]*[\\/])?curl(?:\.exe)?$/i;

export function looksLikeCurl(text: string): boolean {
  return /^\s*(?:[\w.\\/-]*[\\/])?curl(?:\.exe)?(?:\s|$)/i.test(text);
}

/** Short options and the long name each maps to; the long name is the only thing acted on. */
const CURL_SHORT: Record<string, string> = {
  A: "user-agent",
  b: "cookie",
  c: "cookie-jar",
  C: "continue-at",
  d: "data",
  D: "dump-header",
  e: "referer",
  E: "cert",
  f: "fail",
  F: "form",
  g: "globoff",
  G: "get",
  h: "help",
  H: "header",
  i: "include",
  I: "head",
  j: "junk-session-cookies",
  J: "remote-header-name",
  k: "insecure",
  K: "config",
  l: "list-only",
  L: "location",
  m: "max-time",
  M: "manual",
  n: "netrc",
  N: "no-buffer",
  o: "output",
  O: "remote-name",
  p: "proxytunnel",
  P: "ftp-port",
  q: "disable",
  Q: "quote",
  r: "range",
  R: "remote-time",
  s: "silent",
  S: "show-error",
  t: "telnet-option",
  T: "upload-file",
  u: "user",
  U: "proxy-user",
  v: "verbose",
  V: "version",
  w: "write-out",
  x: "proxy",
  X: "request",
  y: "speed-time",
  Y: "speed-limit",
  z: "time-cond",
  Z: "parallel",
  "#": "progress-bar",
  "0": "http1.0",
  "1": "tlsv1",
  "2": "sslv2",
  "3": "sslv3",
  "4": "ipv4",
  "6": "ipv6",
};

const CURL_VALUE_FLAGS = new Set([
  "aws-sigv4",
  "cacert",
  "capath",
  "cert",
  "cert-type",
  "ciphers",
  "config",
  "connect-timeout",
  "continue-at",
  "cookie",
  "cookie-jar",
  "data",
  "data-ascii",
  "data-binary",
  "data-raw",
  "data-urlencode",
  "dns-servers",
  "dump-header",
  "expect100-timeout",
  "form",
  "form-string",
  "ftp-port",
  "header",
  "interface",
  "json",
  "key",
  "key-type",
  "limit-rate",
  "local-port",
  "mail-from",
  "mail-rcpt",
  "max-filesize",
  "max-redirs",
  "max-time",
  "netrc-file",
  "noproxy",
  "oauth2-bearer",
  "output",
  "output-dir",
  "pass",
  "proto",
  "proto-default",
  "proto-redir",
  "proxy",
  "proxy-user",
  "pubkey",
  "quote",
  "range",
  "referer",
  "request",
  "request-target",
  "resolve",
  "retry",
  "retry-delay",
  "retry-max-time",
  "service-name",
  "socks4",
  "socks4a",
  "socks5",
  "socks5-hostname",
  "speed-limit",
  "speed-time",
  "stderr",
  "telnet-option",
  "time-cond",
  "tls13-ciphers",
  "trace",
  "trace-ascii",
  "unix-socket",
  "upload-file",
  "url",
  "user",
  "user-agent",
  "write-out",
]);

const CURL_BOOL_FLAGS = new Set([
  "anyauth",
  "append",
  "basic",
  "compressed",
  "create-dirs",
  "digest",
  "disable",
  "fail",
  "fail-with-body",
  "get",
  "globoff",
  "head",
  "help",
  "http0.9",
  "http1.0",
  "http1.1",
  "http2",
  "http2-prior-knowledge",
  "http3",
  "include",
  "insecure",
  "ipv4",
  "ipv6",
  "junk-session-cookies",
  "list-only",
  "location",
  "location-trusted",
  "manual",
  "negotiate",
  "netrc",
  "next",
  "no-alpn",
  "no-buffer",
  "no-keepalive",
  "no-progress-meter",
  "no-sessionid",
  "ntlm",
  "parallel",
  "path-as-is",
  "progress-bar",
  "proxytunnel",
  "raw",
  "remote-header-name",
  "remote-name",
  "remote-time",
  "show-error",
  "silent",
  "ssl",
  "ssl-no-revoke",
  "ssl-reqd",
  "sslv2",
  "sslv3",
  "styled-output",
  "suppress-connect-headers",
  "tcp-nodelay",
  "tlsv1",
  "tlsv1.0",
  "tlsv1.1",
  "tlsv1.2",
  "tlsv1.3",
  "tr-encoding",
  "trace-time",
  "use-ascii",
  "verbose",
  "version",
  "xattr",
]);

const SHELL_OPERATORS = new Set(["&&", "||", "|", ";", "&", "(", ")", "{", "}"]);

function readSingleQuoted(input: string, start: number): { text: string; next: number } {
  const end = input.indexOf("'", start);
  if (end < 0) return { text: input.slice(start), next: input.length };
  return { text: input.slice(start, end), next: end + 1 };
}

function readDoubleQuoted(input: string, start: number): { text: string; next: number } {
  let out = "";
  let i = start;
  while (i < input.length) {
    const ch = input[i];
    if (ch === '"') return { text: out, next: i + 1 };
    if (ch === "\\") {
      const next = input[i + 1];
      // In double quotes the shell only honours a handful of escapes; everything else, notably
      // `\p` in a Windows path, keeps its backslash.
      if (next === '"' || next === "\\" || next === "$" || next === "`") {
        out += next;
        i += 2;
        continue;
      }
      if (next === "\n") {
        i += 2;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return { text: out, next: i };
}

function readAnsiCQuoted(input: string, start: number): { text: string; next: number } {
  let out = "";
  let i = start;
  while (i < input.length) {
    const ch = input[i];
    if (ch === "'") return { text: out, next: i + 1 };
    if (ch !== "\\") {
      out += ch;
      i += 1;
      continue;
    }
    const esc = input[i + 1];
    i += 2;
    switch (esc) {
      case "n":
        out += "\n";
        break;
      case "t":
        out += "\t";
        break;
      case "r":
        out += "\r";
        break;
      case "a":
        out += "\x07";
        break;
      case "b":
        out += "\b";
        break;
      case "f":
        out += "\f";
        break;
      case "v":
        out += "\v";
        break;
      case "e":
      case "E":
        out += "\x1b";
        break;
      case "x":
      case "u":
      case "U": {
        const width = esc === "x" ? 2 : esc === "u" ? 4 : 8;
        const digits = new RegExp(`^[0-9a-fA-F]{1,${width}}`).exec(input.slice(i));
        if (digits) {
          out += String.fromCodePoint(parseInt(digits[0], 16));
          i += digits[0].length;
        } else {
          out += esc;
        }
        break;
      }
      default:
        if (esc === undefined) return { text: out, next: i };
        out += esc;
    }
  }
  return { text: out, next: i };
}

/**
 * Splits a pasted command the way a POSIX shell would, plus the two things a paste actually
 * carries that a shell wouldn't: `$'…'` from DevTools' "Copy as cURL (bash)" and `^`-continued
 * lines from its cmd.exe variant.
 */
function tokenizeShell(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let started = false;
  let i = 0;
  const flush = () => {
    if (started) tokens.push(current);
    current = "";
    started = false;
  };
  while (i < input.length) {
    const ch = input[i];
    if ((ch === "\\" || ch === "^") && (input[i + 1] === "\n" || input[i + 1] === "\r")) {
      i += input[i + 1] === "\r" && input[i + 2] === "\n" ? 3 : 2;
      continue;
    }
    if (ch === "\\") {
      if (i + 1 < input.length) {
        current += input[i + 1];
        started = true;
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (ch === "$" && input[i + 1] === "'") {
      const read = readAnsiCQuoted(input, i + 2);
      current += read.text;
      started = true;
      i = read.next;
      continue;
    }
    if (ch === "$" && input[i + 1] === '"') {
      i += 1;
      continue;
    }
    if (ch === "'") {
      const read = readSingleQuoted(input, i + 1);
      current += read.text;
      started = true;
      i = read.next;
      continue;
    }
    if (ch === '"') {
      const read = readDoubleQuoted(input, i + 1);
      current += read.text;
      started = true;
      i = read.next;
      continue;
    }
    if (/\s/.test(ch)) {
      flush();
      i += 1;
      continue;
    }
    current += ch;
    started = true;
    i += 1;
  }
  flush();
  return tokens;
}

/** One command per `curl` word: quoting already swallowed any `curl` that was really a value. */
function splitCurlCommands(tokens: string[]): string[][] {
  const commands: string[][] = [];
  let current: string[] = [];
  for (const token of tokens) {
    if (CURL_WORD.test(token)) {
      if (current.length) commands.push(current);
      current = [];
      continue;
    }
    current.push(token);
  }
  if (current.length) commands.push(current);
  return commands;
}

interface CurlDataPart {
  /** Set only for `--data-urlencode name=value`, where the name is known separately. */
  key: string | null;
  value: string;
  /** Path from an `@file` argument. */
  file: string | null;
  urlencode: boolean;
}

/**
 * Parses one cURL invocation. Returns `null` when no URL could be found — every other problem
 * degrades to a warning, because the realistic failure is one unrecognized flag in an otherwise
 * perfectly good DevTools paste.
 */
export function parseCurl(command: string): ApiRequestSpec | null {
  const commands = splitCurlCommands(tokenizeShell(command));
  const tokens = commands[0];
  if (!tokens) return null;
  return parseCurlTokens(tokens, []);
}

function parseCurlTokens(tokens: string[], warnings: string[]): ApiRequestSpec | null {
  const spec = defaultRequestSpec("http");
  const headers: KeyValue[] = [];
  const form: KeyValue[] = [];
  const data: CurlDataPart[] = [];
  const urls: string[] = [];
  let method = "";
  let user = "";
  let authScheme: "basic" | "digest" = "basic";
  let uploadFile = "";
  let asGet = false;
  let asHead = false;
  let compressed = false;

  const setHeader = (raw: string) => {
    const colon = raw.indexOf(":");
    if (colon < 0) {
      // `-H "X-Empty;"` is curl's way of sending a header with no value.
      const bare = raw.replace(/;$/, "").trim();
      if (bare) headers.push(kv(bare, ""));
      return;
    }
    headers.push(kv(raw.slice(0, colon).trim(), raw.slice(colon + 1).trim()));
  };

  const addData = (value: string, opts: { allowFile: boolean; urlencode?: boolean }) => {
    if (opts.urlencode) {
      const at = value.indexOf("@");
      const eq = value.indexOf("=");
      if (at >= 0 && (eq < 0 || at < eq)) {
        warnings.push(`--data-urlencode reading from a file isn't supported: ${value}`);
        return;
      }
      if (eq < 0) {
        data.push({ key: null, value, file: null, urlencode: true });
        return;
      }
      data.push({
        key: value.slice(0, eq),
        value: value.slice(eq + 1),
        file: null,
        urlencode: true,
      });
      return;
    }
    if (opts.allowFile && value.startsWith("@")) {
      const path = value.slice(1);
      if (path === "-") {
        warnings.push("Body read from stdin (@-) can't be imported.");
        return;
      }
      data.push({ key: null, value: "", file: path, urlencode: false });
      return;
    }
    data.push({ key: null, value, file: null, urlencode: false });
  };

  const addForm = (raw: string) => {
    const eq = raw.indexOf("=");
    if (eq < 0) {
      warnings.push(`Ignored malformed --form value: ${raw}`);
      return;
    }
    const name = raw.slice(0, eq);
    let rest = raw.slice(eq + 1);
    let contentType = "";
    let filename = "";
    const parts = rest.split(";");
    if (parts.length > 1) {
      rest = parts[0];
      for (const attr of parts.slice(1)) {
        const [attrKey, ...attrRest] = attr.split("=");
        const attrValue = attrRest.join("=");
        if (attrKey.trim() === "type") contentType = attrValue;
        else if (attrKey.trim() === "filename") filename = attrValue;
      }
    }
    if (rest.startsWith("@") || rest.startsWith("<")) {
      form.push(
        kv(name, "", {
          type: "file",
          src: rest.slice(1),
          // `;type=` has no column of its own, so it survives where a human will still see it.
          description: [contentType && `Content-Type: ${contentType}`, filename && `filename: ${filename}`]
            .filter(Boolean)
            .join(", "),
        }),
      );
      return;
    }
    form.push(kv(name, rest, { description: contentType ? `Content-Type: ${contentType}` : "" }));
  };

  const applyFlag = (name: string, value: string | null): void => {
    switch (name) {
      case "request":
        method = (value ?? "").toUpperCase();
        return;
      case "header":
        if (value !== null) setHeader(value);
        return;
      case "url":
        if (value) urls.push(value);
        return;
      case "data":
      case "data-ascii":
        addData(value ?? "", { allowFile: true });
        return;
      case "data-raw":
        addData(value ?? "", { allowFile: false });
        return;
      case "data-binary":
        addData(value ?? "", { allowFile: true });
        return;
      case "data-urlencode":
        addData(value ?? "", { allowFile: false, urlencode: true });
        return;
      case "json":
        addData(value ?? "", { allowFile: true });
        if (!headerValue(headers, "content-type")) headers.push(kv("Content-Type", "application/json"));
        if (!headerValue(headers, "accept")) headers.push(kv("Accept", "application/json"));
        return;
      case "form":
      case "form-string":
        if (value !== null) addForm(value);
        return;
      case "user":
        user = value ?? "";
        return;
      case "oauth2-bearer":
        spec.auth = defaultAuth("bearer");
        spec.auth.bearer.token = value ?? "";
        return;
      case "aws-sigv4": {
        // `aws:amz:<region>:<service>` — the keys themselves arrive through `-u`.
        const parts = (value ?? "").split(":");
        spec.auth = defaultAuth("awsv4");
        spec.auth.awsv4.region = parts[2] ?? "";
        spec.auth.awsv4.service = parts[3] ?? "";
        return;
      }
      case "digest":
        authScheme = "digest";
        return;
      case "basic":
        authScheme = "basic";
        return;
      case "user-agent":
        headers.push(kv("User-Agent", value ?? ""));
        return;
      case "referer":
        headers.push(kv("Referer", value ?? ""));
        return;
      case "cookie":
        if (value && value.includes("=")) headers.push(kv("Cookie", value));
        else if (value) warnings.push(`Cookies read from a file aren't imported: ${value}`);
        return;
      case "upload-file":
        uploadFile = value ?? "";
        return;
      case "get":
        asGet = true;
        return;
      case "head":
        asHead = true;
        return;
      case "insecure":
        spec.settings.verifySsl = false;
        return;
      case "location":
        spec.settings.followRedirects = true;
        return;
      case "location-trusted":
        spec.settings.followRedirects = true;
        spec.settings.keepAuthOnRedirect = true;
        return;
      case "max-redirs":
        spec.settings.maxRedirects = num(value, 10);
        return;
      case "max-time":
        spec.settings.timeoutMs = Math.round(num(value, 0) * 1000) || null;
        return;
      case "path-as-is":
        spec.settings.encodeUrl = false;
        return;
      case "compressed":
        compressed = true;
        return;
      case "proxy":
      case "proxy-user":
        warnings.push("Proxy settings are configured globally in CodeFlow, not per request.");
        return;
      case "cert":
      case "key":
      case "cacert":
      case "capath":
        warnings.push("Client certificates are configured in the API settings, not per request.");
        return;
      case "next":
        warnings.push("--next isn't supported; only the first request in the command was imported.");
        return;
      default:
        if (!CURL_BOOL_FLAGS.has(name) && !CURL_VALUE_FLAGS.has(name)) {
          warnings.push(`Ignored unsupported cURL option: --${name}`);
        }
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (SHELL_OPERATORS.has(token)) continue;

    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = (eq > 0 ? token.slice(2, eq) : token.slice(2)).toLowerCase();
      const inlineValue = eq > 0 ? token.slice(eq + 1) : null;
      if (CURL_VALUE_FLAGS.has(name)) {
        applyFlag(name, inlineValue ?? tokens[++i] ?? "");
      } else if (CURL_BOOL_FLAGS.has(name) || name.startsWith("no-")) {
        applyFlag(name, inlineValue);
      } else if (inlineValue !== null) {
        applyFlag(name, inlineValue);
      } else {
        // Unknown option: only steal the next token if it can't be the URL.
        const next = tokens[i + 1];
        const consumable = next !== undefined && !next.startsWith("-") && !isLikelyUrl(next);
        applyFlag(name, consumable ? tokens[++i] : null);
      }
      continue;
    }

    if (token.startsWith("-") && token.length > 1) {
      const cluster = token.slice(1);
      for (let c = 0; c < cluster.length; c++) {
        const long = CURL_SHORT[cluster[c]];
        if (!long) {
          warnings.push(`Ignored unsupported cURL option: -${cluster[c]}`);
          continue;
        }
        if (CURL_VALUE_FLAGS.has(long)) {
          const attached = cluster.slice(c + 1);
          applyFlag(long, attached.length ? attached : (tokens[++i] ?? ""));
          break;
        }
        applyFlag(long, null);
      }
      continue;
    }

    urls.push(token);
  }

  if (!urls.length) return null;
  if (urls.length > 1) {
    warnings.push(`Only the first of ${urls.length} URLs in the command was imported.`);
  }

  const split = splitQuery(normalizeUrl(urls[0]));
  spec.url = split.url;
  spec.params = split.params;
  spec.headers = headers;

  if (compressed && !headerValue(headers, "accept-encoding")) {
    headers.push(kv("Accept-Encoding", "gzip, deflate, br"));
  }
  if (user) {
    const colon = user.indexOf(":");
    const username = colon < 0 ? user : user.slice(0, colon);
    const password = colon < 0 ? "" : user.slice(colon + 1);
    if (spec.auth.type === "awsv4") {
      spec.auth.awsv4.accessKey = username;
      spec.auth.awsv4.secretKey = password;
    } else {
      spec.auth = defaultAuth(authScheme);
      // Checked off the freshly-built config rather than off `authScheme`: the flag is assigned
      // inside the option-parsing callback, which TypeScript can't follow, so `authScheme` is
      // still narrowed to its initializer here.
      if (spec.auth.type === "digest") spec.auth.digest = { username, password };
      else spec.auth.basic = { username, password };
    }
  }

  if (asGet && data.length) {
    for (const part of data) {
      if (part.file) {
        warnings.push("`-G` with a file body isn't supported.");
        continue;
      }
      if (part.key !== null) spec.params.push(kv(part.key, part.value));
      else spec.params.push(...formRows(part.value));
    }
  } else {
    applyCurlBody(spec, data, form, uploadFile, headers, warnings);
  }

  spec.method =
    method ||
    (asHead
      ? "HEAD"
      : uploadFile
        ? "PUT"
        : spec.body.mode !== "none" && !asGet
          ? "POST"
          : "GET");
  return spec;
}

function applyCurlBody(
  spec: ApiRequestSpec,
  data: CurlDataPart[],
  form: KeyValue[],
  uploadFile: string,
  headers: KeyValue[],
  warnings: string[],
): void {
  if (form.length) {
    spec.body.mode = "formdata";
    spec.body.formdata = form;
    return;
  }
  if (uploadFile) {
    spec.body.mode = "binary";
    spec.body.binaryPath = uploadFile;
    return;
  }
  if (!data.length) return;

  const fileParts = data.filter((d) => d.file);
  if (fileParts.length) {
    if (fileParts.length > 1 || data.length > fileParts.length) {
      warnings.push("Only the first file body of the command was imported.");
    }
    spec.body.mode = "binary";
    spec.body.binaryPath = fileParts[0].file ?? "";
    return;
  }

  const contentType = headerValue(headers, "content-type").toLowerCase();
  const allNamedUrlencode = data.every((d) => d.urlencode && d.key !== null);
  if (allNamedUrlencode) {
    spec.body.mode = "urlencoded";
    spec.body.urlencoded = data.map((d) => kv(d.key ?? "", d.value));
    return;
  }

  const joined = data
    .map((d) =>
      d.urlencode
        ? d.key
          ? `${d.key}=${encodePreservingVars(d.value)}`
          : encodePreservingVars(d.value)
        : d.value,
    )
    .join("&");

  if (
    contentType.includes("x-www-form-urlencoded") ||
    (!contentType && looksLikeFormBody(joined))
  ) {
    spec.body.mode = "urlencoded";
    spec.body.urlencoded = formRows(joined);
    return;
  }
  spec.body.mode = "raw";
  spec.body.raw = joined;
  spec.body.rawLanguage = languageFor(contentType, joined);
}

function isLikelyUrl(token: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(token) || /^[\w.-]+\.[a-zA-Z]{2,}(?:[:/?]|$)/.test(token);
}

/** curl accepts a schemeless host; loopback gets http because nothing serves TLS there by default. */
function normalizeUrl(url: string): string {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(url) || url.startsWith("{{")) return url;
  const host = url.split(/[/?#]/)[0];
  const local = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?$/i.test(host);
  return `${local ? "http" : "https"}://${url}`;
}

function importCurl(text: string, warnings: string[]): ImportResult {
  const commands = splitCurlCommands(tokenizeShell(text));
  const collection = emptyCollection("cURL import");
  for (const tokens of commands) {
    const spec = parseCurlTokens(tokens, warnings);
    if (!spec) {
      warnings.push("Skipped a command with no URL.");
      continue;
    }
    collection.items.push(requestItem(nameFromUrl(spec.method, spec.url), spec));
  }
  return {
    format: "curl",
    collections: collection.items.length ? [collection] : [],
    environments: [],
    warnings,
  };
}

// ---------------------------------------------------------------------------
// .http / .rest files (VS Code's REST Client, JetBrains' HTTP Client)
// ---------------------------------------------------------------------------

const HTTP_FILE_METHODS = "GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE|CONNECT";
const HTTP_REQUEST_LINE = new RegExp(`^(?:(${HTTP_FILE_METHODS})\\s+)?(\\S+?)(?:\\s+HTTP\\/[\\d.]+)?\\s*$`);
const HTTP_FILE_VARIABLE = /^@([A-Za-z_][\w.-]*)\s*=\s*(.*)$/;

/** Comment lines: `#` and `//`, but not the `###` that separates requests. */
function isHttpComment(line: string): boolean {
  return (line.startsWith("#") && !line.startsWith("###")) || line.startsWith("//");
}

/** Whether `line` opens a request: a method and a URL, or a bare absolute URL (an implicit GET). */
function httpRequestLine(line: string): { method: string; url: string } | null {
  const trimmed = line.trim();
  const withMethod = new RegExp(`^(${HTTP_FILE_METHODS})\\s+\\S`).test(trimmed);
  if (!withMethod && !/^https?:\/\/\S+/i.test(trimmed) && !/^\{\{[^}]+\}\}\S*$/.test(trimmed)) return null;
  const match = HTTP_REQUEST_LINE.exec(trimmed);
  if (!match) return null;
  return { method: match[1] ?? "GET", url: match[2] };
}

/** The first meaningful line opens a request — what both clients' files look like. */
function looksLikeHttpFile(text: string): boolean {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("###") || isHttpComment(line) || HTTP_FILE_VARIABLE.test(line)) continue;
    return new RegExp(`^(${HTTP_FILE_METHODS})\\s+\\S`).test(line) || /^https?:\/\/\S+$/i.test(line);
  }
  return false;
}

/** One request of a `.http` file, as written: where it starts, and what it says. */
export interface HttpFileRequest {
  /** 0-based line of the request line — where the editor puts its «Enviar». */
  line: number;
  name: string;
  spec: ApiRequestSpec;
}

/**
 * Every request in a `.http`/`.rest` file, and the file's `@name = value` variables.
 *
 * The two clients share the shape this reads: blocks split by `###` (whatever follows names the
 * block), a request line (`METHOD url [HTTP/1.1]`, or a bare URL meaning GET) with `?`/`&`
 * continuation lines, headers up to the first blank line, then the body. `# @name x` names a
 * request. What only one client understands — JetBrains' `> {% handler %}` scripts, a body read
 * from `< ./file` — is reported, not guessed at. Both clients write variables as `{{name}}`, which
 * is this app's syntax too, so they pass through untouched.
 */
export function parseHttpFile(text: string, warnings: string[] = []): { requests: HttpFileRequest[]; variables: ApiVariable[] } {
  const lines = text.split(/\r?\n/);
  const variables: ApiVariable[] = [];
  const requests: HttpFileRequest[] = [];
  let blockName = "";
  let index = 0;
  while (index < lines.length) {
    const line = lines[index].trim();
    if (line.startsWith("###")) {
      blockName = line.replace(/^#+/, "").trim();
      index += 1;
      continue;
    }
    const variableMatch = HTTP_FILE_VARIABLE.exec(line);
    if (variableMatch) {
      if (!variables.some((v) => v.key === variableMatch[1])) variables.push(variable(variableMatch[1], variableMatch[2].trim()));
      index += 1;
      continue;
    }
    const nameMatch = /^(?:#|\/\/)\s*@name\s+(.+)$/.exec(line);
    if (nameMatch) {
      blockName = nameMatch[1].trim();
      index += 1;
      continue;
    }
    if (line === "" || isHttpComment(line)) {
      index += 1;
      continue;
    }
    const opened = httpRequestLine(line);
    if (!opened) {
      warnings.push(`Skipped a line that is not a request: ${line.slice(0, 60)}`);
      index += 1;
      continue;
    }
    const start = index;
    let url = opened.url;
    index += 1;
    // REST Client's multi-line query: lines starting with `?` or `&` right after the request line.
    while (index < lines.length && /^\s*[?&]/.test(lines[index])) {
      url += lines[index].trim();
      index += 1;
    }
    const headers: KeyValue[] = [];
    while (index < lines.length && lines[index].trim() !== "" && !lines[index].trim().startsWith("###")) {
      const header = lines[index].trim();
      index += 1;
      if (isHttpComment(header)) continue;
      const colon = header.indexOf(":");
      if (colon > 0) headers.push(kv(header.slice(0, colon).trim(), header.slice(colon + 1).trim()));
    }
    const bodyLines: string[] = [];
    while (index < lines.length && !lines[index].trim().startsWith("###")) {
      bodyLines.push(lines[index]);
      index += 1;
    }
    let body = bodyLines.join("\n");
    // JetBrains' response handler and output redirection end the body.
    const handlerAt = body.search(/^\s*>\s*(?:\{%|>|\S+\.js)/m);
    if (handlerAt >= 0) {
      warnings.push("Response handler scripts (`> {% ... %}`) are not imported.");
      body = body.slice(0, handlerAt);
    }
    body = body.replace(/\s+$/, "");
    const spec = defaultRequestSpec("http");
    spec.method = opened.method.toUpperCase();
    const split = splitQuery(url);
    spec.url = split.url;
    spec.params = split.params;
    spec.headers = headers;
    if (body.trim() !== "") {
      if (/^<\s+\S/.test(body.trim())) {
        warnings.push(`A body read from a file (${body.trim().slice(0, 60)}) is not imported.`);
      } else {
        const contentType = headerValue(headers, "content-type");
        if (contentType.toLowerCase().includes("x-www-form-urlencoded") && looksLikeFormBody(body.replace(/\s*\n\s*/g, ""))) {
          spec.body = { ...spec.body, mode: "urlencoded", urlencoded: formRows(body.replace(/\s*\n\s*/g, "")) };
        } else {
          spec.body = { ...spec.body, mode: "raw", raw: body, rawLanguage: languageFor(contentType, body) };
        }
      }
    }
    requests.push({ line: start, name: blockName || nameFromUrl(spec.method, spec.url), spec });
    blockName = "";
  }
  return { requests, variables };
}

/**
 * A request of a `.http` file with the file's own `@name = value` variables written into it — what
 * «Enviar» from the editor opens, since those variables live in the file and not in any environment.
 * Variables the file does not define (`{{token}}` from an environment) are left for the API client.
 */
export function inlineFileVariables(spec: ApiRequestSpec, variables: ApiVariable[]): ApiRequestSpec {
  if (variables.length === 0) return spec;
  const values = new Map(variables.map((v) => [v.key, v.currentValue]));
  const expand = (text: string): string => {
    let out = text;
    // Twice, for a variable defined from another (`@url = {{host}}/v1`).
    for (let pass = 0; pass < 2; pass += 1) {
      out = out.replace(/\{\{\s*([A-Za-z_][\w.-]*)\s*\}\}/g, (whole, name: string) => values.get(name) ?? whole);
    }
    return out;
  };
  const rows = (list: KeyValue[]) => list.map((row) => ({ ...row, key: expand(row.key), value: expand(row.value) }));
  return {
    ...spec,
    url: expand(spec.url),
    params: rows(spec.params),
    headers: rows(spec.headers),
    body: { ...spec.body, raw: expand(spec.body.raw), urlencoded: rows(spec.body.urlencoded) },
  };
}

function importHttpFile(text: string, warnings: string[]): ImportResult {
  const { requests, variables } = parseHttpFile(text, warnings);
  const collection = emptyCollection("HTTP file");
  collection.variables = variables;
  for (const request of requests) collection.items.push(requestItem(request.name, request.spec));
  return { format: "http", collections: collection.items.length ? [collection] : [], environments: [], warnings };
}

// ---------------------------------------------------------------------------
// Postman
// ---------------------------------------------------------------------------

/** Postman writes descriptions either as a string or as `{ content, type }`. */
function pmDescription(v: unknown): string {
  if (typeof v === "string") return v;
  if (isObj(v)) return str(v.content);
  return "";
}

function pmKeyValues(v: unknown): KeyValue[] {
  return objs(v).map((row) =>
    kv(str(row.key ?? row.name), str(row.value), {
      description: pmDescription(row.description),
      enabled: row.disabled !== true,
    }),
  );
}

/** `header` may arrive as the raw block a user pasted into Postman's bulk editor. */
function pmHeaders(v: unknown): KeyValue[] {
  if (typeof v === "string") {
    return v
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const colon = line.indexOf(":");
        return colon < 0 ? kv(line, "") : kv(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
      });
  }
  return pmKeyValues(v);
}

function pmAuthParams(node: Json, kind: string): Record<string, string> {
  const raw = node[kind];
  const out: Record<string, string> = {};
  if (Array.isArray(raw)) {
    for (const entry of objs(raw)) out[str(entry.key)] = str(entry.value);
  } else if (isObj(raw)) {
    for (const [key, value] of Object.entries(raw)) out[key] = str(value);
  }
  return out;
}

const JWT_ALGORITHMS: JwtAlgorithm[] = [
  "HS256",
  "HS384",
  "HS512",
  "RS256",
  "RS384",
  "RS512",
  "ES256",
  "ES384",
];

function pmAuth(node: unknown, warnings: string[]): AuthConfig | null {
  if (!isObj(node)) return null;
  const type = str(node.type);
  if (!type) return null;
  const params = pmAuthParams(node, type);
  switch (type) {
    case "noauth":
      return defaultAuth("none");
    case "basic": {
      const auth = defaultAuth("basic");
      auth.basic = { username: params.username ?? "", password: params.password ?? "" };
      return auth;
    }
    case "bearer": {
      const auth = defaultAuth("bearer");
      auth.bearer = { token: params.token ?? "" };
      return auth;
    }
    case "apikey": {
      const auth = defaultAuth("apikey");
      auth.apikey = {
        key: params.key ?? "",
        value: params.value ?? "",
        addTo: params.in === "query" ? "query" : "header",
      };
      return auth;
    }
    case "digest": {
      const auth = defaultAuth("digest");
      auth.digest = { username: params.username ?? "", password: params.password ?? "" };
      return auth;
    }
    case "awsv4": {
      const auth = defaultAuth("awsv4");
      auth.awsv4 = {
        accessKey: params.accessKey ?? "",
        secretKey: params.secretKey ?? "",
        sessionToken: params.sessionToken ?? "",
        region: params.region ?? "",
        service: params.service ?? "",
      };
      return auth;
    }
    case "jwt": {
      const auth = defaultAuth("jwt");
      const algorithm = params.algorithm as JwtAlgorithm | undefined;
      auth.jwt = {
        ...auth.jwt,
        algorithm: algorithm && JWT_ALGORITHMS.includes(algorithm) ? algorithm : "HS256",
        secret: params.secret ?? "",
        secretBase64: params.isSecretBase64Encoded === "true",
        headerJson: params.header || "{}",
        payloadJson: params.payload || "{}",
        addTo: params.addTokenTo === "queryParams" ? "query" : "header",
        headerPrefix: params.headerPrefix || "Bearer",
        queryParamName: params.queryParamKey || "token",
      };
      return auth;
    }
    case "oauth2": {
      const auth = defaultAuth("oauth2");
      const grant = params.grant_type ?? "";
      const grantType: OAuth2GrantType =
        grant === "authorization_code_with_pkce"
          ? "authorization_code_pkce"
          : grant === "password_credentials"
            ? "password"
            : grant === "authorization_code" || grant === "implicit" || grant === "client_credentials"
              ? grant
              : "client_credentials";
      auth.oauth2 = {
        ...auth.oauth2,
        grantType,
        authUrl: params.authUrl ?? "",
        accessTokenUrl: params.accessTokenUrl ?? "",
        clientId: params.clientId ?? "",
        clientSecret: params.clientSecret ?? "",
        scope: params.scope ?? "",
        state: params.state ?? "",
        username: params.username ?? "",
        password: params.password ?? "",
        redirectUri: params.redirect_uri || auth.oauth2.redirectUri,
        audience: params.audience ?? "",
        resource: params.resource ?? "",
        clientAuth: params.client_authentication === "body" ? "body" : "header",
        accessToken: params.accessToken ?? "",
        refreshToken: params.refreshToken ?? "",
        headerPrefix: params.headerPrefix || "Bearer",
        addTo: params.addTokenTo === "queryParams" ? "query" : "header",
      };
      return auth;
    }
    default:
      warnings.push(`Postman auth type "${type}" isn't supported; the request was left with no auth.`);
      return defaultAuth("none");
  }
}

function pmScripts(node: Json): { pre: string; post: string } {
  let pre = "";
  let post = "";
  for (const event of objs(node.event)) {
    const script = isObj(event.script) ? event.script : {};
    const exec = script.exec;
    const code = Array.isArray(exec) ? exec.map((line) => str(line)).join("\n") : str(exec);
    if (!code.trim()) continue;
    if (str(event.listen) === "prerequest") pre = code;
    else if (str(event.listen) === "test") post = code;
  }
  return { pre, post };
}

function pmVariables(v: unknown): ApiVariable[] {
  return objs(v).map((row) =>
    variable(str(row.key), str(row.value), {
      secret: str(row.type) === "secret",
      enabled: row.disabled !== true && row.enabled !== false,
      description: pmDescription(row.description),
    }),
  );
}

function pmUrl(v: unknown): { url: string; params: KeyValue[]; pathVars: KeyValue[] } {
  if (typeof v === "string") {
    const split = splitQuery(v);
    return { ...split, pathVars: [] };
  }
  if (!isObj(v)) return { url: "", params: [], pathVars: [] };

  const pathVars = objs(v.variable)
    .filter((entry) => str(entry.key))
    .map((entry) =>
      kv(str(entry.key), str(entry.value), { description: pmDescription(entry.description) }),
    );

  const structuredQuery = Array.isArray(v.query) ? pmKeyValues(v.query) : null;
  const raw = str(v.raw);
  if (raw) {
    const split = splitQuery(raw);
    return { url: split.url, params: structuredQuery ?? split.params, pathVars };
  }

  const protocol = str(v.protocol);
  const host = Array.isArray(v.host) ? v.host.map((h) => str(h)).join(".") : str(v.host);
  const port = str(v.port);
  const path = Array.isArray(v.path) ? v.path.map((p) => str(p)).join("/") : str(v.path);
  const authority = port ? `${host}:${port}` : host;
  const url = `${protocol ? `${protocol}://` : ""}${authority}${path ? `/${path.replace(/^\//, "")}` : ""}`;
  return { url, params: structuredQuery ?? [], pathVars };
}

function pmBody(spec: ApiRequestSpec, node: unknown, warnings: string[]): void {
  if (!isObj(node)) return;
  const mode = str(node.mode);
  switch (mode) {
    case "raw": {
      spec.body.mode = "raw";
      spec.body.raw = str(node.raw);
      const options = isObj(node.options) && isObj(node.options.raw) ? node.options.raw : {};
      const language = str(options.language);
      spec.body.rawLanguage =
        language === "json" ||
        language === "xml" ||
        language === "text" ||
        language === "javascript" ||
        language === "html"
          ? language
          : languageFor(headerValue(spec.headers, "content-type"), spec.body.raw);
      return;
    }
    case "formdata":
      spec.body.mode = "formdata";
      spec.body.formdata = objs(node.formdata).map((row) => {
        const src = Array.isArray(row.src) ? str(row.src[0]) : str(row.src);
        const isFile = str(row.type) === "file";
        return kv(str(row.key), isFile ? "" : str(row.value), {
          type: isFile ? "file" : "text",
          src: isFile ? src : "",
          description: pmDescription(row.description),
          enabled: row.disabled !== true,
        });
      });
      return;
    case "urlencoded":
      spec.body.mode = "urlencoded";
      spec.body.urlencoded = pmKeyValues(node.urlencoded);
      return;
    case "file":
      spec.body.mode = "binary";
      spec.body.binaryPath = isObj(node.file) ? str(node.file.src) : "";
      return;
    case "graphql": {
      const gql = isObj(node.graphql) ? node.graphql : {};
      spec.protocol = "graphql";
      spec.body.mode = "graphql";
      spec.body.graphql = {
        query: str(gql.query),
        variables: typeof gql.variables === "string" ? gql.variables : JSON.stringify(gql.variables ?? {}, null, 2),
        operationName: str(gql.operationName),
      };
      return;
    }
    case "":
      return;
    default:
      warnings.push(`Postman body mode "${mode}" isn't supported.`);
  }
}

function pmExamples(v: unknown): SavedExample[] {
  return objs(v).map((response) => ({
    id: crypto.randomUUID(),
    name: str(response.name) || str(response.code) || "Example",
    status: num(response.code, 200),
    statusText: str(response.status),
    headers: pmKeyValues(response.header),
    body: str(response.body),
  }));
}

function pmRequestSpec(node: Json, warnings: string[]): ApiRequestSpec {
  const spec = defaultRequestSpec("http");
  const request = node.request;
  if (typeof request === "string") {
    const split = splitQuery(request);
    spec.url = split.url;
    spec.params = split.params;
    spec.method = "GET";
    return spec;
  }
  if (!isObj(request)) return spec;

  spec.method = (str(request.method) || "GET").toUpperCase();
  spec.headers = pmHeaders(request.header);
  const url = pmUrl(request.url);
  spec.url = url.url;
  spec.params = url.params;
  spec.pathVars = url.pathVars;
  spec.description = pmDescription(request.description);
  pmBody(spec, request.body, warnings);

  const auth = pmAuth(request.auth, warnings);
  spec.auth = auth ?? defaultAuth("inherit");

  const scripts = pmScripts(node);
  spec.preScript = scripts.pre;
  spec.postScript = scripts.post;
  spec.examples = pmExamples(node.response);
  return spec;
}

function pmItems(nodes: Json[], warnings: string[]): ImportedItem[] {
  const items: ImportedItem[] = [];
  for (const node of nodes) {
    if (Array.isArray(node.item)) {
      const scripts = pmScripts(node);
      items.push({
        kind: "folder",
        name: str(node.name) || "Folder",
        description: pmDescription(node.description),
        auth: pmAuth(node.auth, warnings),
        preScript: scripts.pre,
        postScript: scripts.post,
        items: pmItems(objs(node.item), warnings),
      });
      continue;
    }
    if (node.request !== undefined) {
      items.push(requestItem(str(node.name) || "Request", pmRequestSpec(node, warnings)));
      continue;
    }
    warnings.push(`Skipped a Postman item with neither requests nor children: ${str(node.name)}`);
  }
  return items;
}

function importPostman(doc: Json, warnings: string[]): ImportResult {
  // Environment and Globals exports share the collection format's file extension but not its shape.
  if (Array.isArray(doc.values)) {
    return {
      format: "postman",
      collections: [],
      environments: [
        {
          name: str(doc.name) || (str(doc._postman_variable_scope) === "globals" ? "Globals" : "Environment"),
          variables: objs(doc.values).map((row) =>
            variable(str(row.key), str(row.value), {
              secret: str(row.type) === "secret",
              enabled: row.enabled !== false,
              description: pmDescription(row.description),
            }),
          ),
        },
      ],
      warnings,
    };
  }

  const info = isObj(doc.info) ? doc.info : {};
  if (!Array.isArray(doc.item) && Array.isArray(doc.requests)) {
    warnings.push("Postman Collection v1 isn't supported. Re-export the collection as v2.1.");
    return { format: "postman", collections: [], environments: [], warnings };
  }

  const scripts = pmScripts(doc);
  const collection: ImportedCollection = {
    name: str(info.name) || "Imported collection",
    description: pmDescription(info.description),
    auth: pmAuth(doc.auth, warnings),
    variables: pmVariables(doc.variable),
    preScript: scripts.pre,
    postScript: scripts.post,
    items: pmItems(objs(doc.item), warnings),
  };
  return { format: "postman", collections: [collection], environments: [], warnings };
}

// ---------------------------------------------------------------------------
// OpenAPI 3.x / Swagger 2.0
// ---------------------------------------------------------------------------

const OAS_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

interface OasContext {
  doc: Json;
  swagger: boolean;
  warnings: string[];
  /** Whether documented responses are mapped to saved examples. */
  examples: boolean;
  /** `ImportOptions.sourceUrl` — what a declared server is relative *to*, and the host when none. */
  sourceUrl: string;
  /** Variable names the imported auth blocks reference, collected as the operations are walked. */
  credentials: Set<string>;
}

/** Local `$ref` only. A remote document can't be fetched from here, so it becomes a warning and
 * an empty schema rather than a failed import. */
function deref(ctx: OasContext, node: unknown, depth = 0): unknown {
  if (!isObj(node) || typeof node.$ref !== "string" || depth > 16) return node;
  const ref = node.$ref;
  if (!ref.startsWith("#/")) {
    ctx.warnings.push(`Remote $ref not resolved: ${ref}`);
    return {};
  }
  const segments = ref
    .slice(2)
    .split("/")
    .map((s) => decodeSafe(s).replace(/~1/g, "/").replace(/~0/g, "~"));
  let cursor: unknown = ctx.doc;
  for (const segment of segments) {
    if (isObj(cursor)) cursor = cursor[segment];
    else if (Array.isArray(cursor)) cursor = cursor[Number(segment)];
    else {
      ctx.warnings.push(`Unresolvable $ref: ${ref}`);
      return {};
    }
  }
  if (cursor === undefined) {
    ctx.warnings.push(`Unresolvable $ref: ${ref}`);
    return {};
  }
  return deref(ctx, cursor, depth + 1);
}

function stringExampleFor(format: string): string {
  switch (format) {
    case "date":
      return "2024-01-01";
    case "date-time":
      return "2024-01-01T00:00:00Z";
    case "uuid":
      return "00000000-0000-0000-0000-000000000000";
    case "email":
      return "user@example.com";
    case "uri":
    case "url":
      return "https://example.com";
    case "hostname":
      return "example.com";
    case "ipv4":
      return "127.0.0.1";
    case "password":
      return "password";
    case "byte":
    case "binary":
      return "";
    default:
      return "string";
  }
}

/** Builds the request body a user can actually edit: literal examples win, otherwise the schema
 * is walked into a skeleton. */
function synthesize(ctx: OasContext, schema: unknown, seen: Set<Json>, depth: number): unknown {
  const s = deref(ctx, schema);
  if (!isObj(s) || depth > 8) return null;
  if (s.example !== undefined) return s.example;
  if (s.default !== undefined) return s.default;
  if (s.const !== undefined) return s.const;
  if (Array.isArray(s.enum) && s.enum.length) return s.enum[0];
  if (seen.has(s)) return {};
  seen.add(s);
  try {
    if (Array.isArray(s.allOf)) {
      const merged: Json = {};
      for (const part of s.allOf) {
        const value = synthesize(ctx, part, seen, depth + 1);
        if (isObj(value)) Object.assign(merged, value);
      }
      return merged;
    }
    const variant = Array.isArray(s.oneOf) ? s.oneOf[0] : Array.isArray(s.anyOf) ? s.anyOf[0] : null;
    if (variant) return synthesize(ctx, variant, seen, depth + 1);

    const type = Array.isArray(s.type) ? str(s.type[0]) : str(s.type);
    if (type === "array" || s.items !== undefined) {
      return [synthesize(ctx, s.items, seen, depth + 1)];
    }
    if (type === "object" || isObj(s.properties)) {
      const out: Json = {};
      for (const [key, value] of Object.entries(isObj(s.properties) ? s.properties : {})) {
        out[key] = synthesize(ctx, value, seen, depth + 1);
      }
      return out;
    }
    if (type === "integer" || type === "number") return 0;
    if (type === "boolean") return true;
    if (type === "null") return null;
    return stringExampleFor(str(s.format));
  } finally {
    seen.delete(s);
  }
}

function oasMediaExample(ctx: OasContext, media: Json): unknown {
  if (media.example !== undefined) return media.example;
  if (isObj(media.examples)) {
    const first = Object.values(media.examples)[0];
    const resolved = deref(ctx, first);
    if (isObj(resolved) && "value" in resolved) return resolved.value;
    if (resolved !== undefined) return resolved;
  }
  if (media.schema !== undefined) return synthesize(ctx, media.schema, new Set(), 0);
  return undefined;
}

function oasParamExample(ctx: OasContext, param: Json): string {
  if (param.example !== undefined) return scalarText(param.example);
  if (isObj(param.examples)) {
    const first = deref(ctx, Object.values(param.examples)[0]);
    if (isObj(first) && "value" in first) return scalarText(first.value);
  }
  // Swagger 2 puts `type`/`default` on the parameter itself; OpenAPI 3 nests them in `schema`.
  const schema = param.schema !== undefined ? param.schema : param;
  const value = synthesize(ctx, schema, new Set(), 0);
  return scalarText(value);
}

function oasServerUrl(ctx: OasContext): string {
  if (ctx.swagger) {
    const schemes = arr(ctx.doc.schemes).map((s) => str(s));
    const scheme = schemes.includes("https") ? "https" : (schemes[0] ?? "https");
    const host = str(ctx.doc.host);
    const basePath = str(ctx.doc.basePath).replace(/\/$/, "");
    if (!host) return basePath;
    return `${scheme}://${host}${basePath}`;
  }
  const server = objs(ctx.doc.servers)[0];
  if (!server) return "";
  let url = str(server.url);
  // Server templating (`https://{region}.api.com`) resolves through the declared defaults.
  if (isObj(server.variables)) {
    for (const [key, value] of Object.entries(server.variables)) {
      if (!isObj(value)) continue;
      url = url.replace(new RegExp(`\\{${key}\\}`, "g"), str(value.default));
    }
  }
  return url.replace(/\/$/, "");
}

/**
 * What the document declares, made absolute — the value `{{baseUrl}}` is imported with.
 *
 * Two shapes reach here without a host: nothing at all, and a root-relative `servers` entry. Both
 * are legal and both are unusable on their own; a request row reading `/v1/orders` cannot be sent.
 * Swagger UI resolves them against the URL it loaded the document from, so when we fetched the
 * document we resolve them the same way and the import arrives ready to send.
 *
 * A pasted or opened file has no such URL, so it keeps today's behaviour: relative in, relative out.
 */
function oasBaseUrl(ctx: OasContext): string {
  const declared = oasServerUrl(ctx);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(declared)) return declared;
  if (!ctx.sourceUrl) return declared;
  try {
    // `declared || "/"` — with nothing declared the origin *is* the base, because a path that was
    // written without a server is written from the root.
    return new URL(declared || "/", ctx.sourceUrl).toString().replace(/\/$/, "");
  } catch {
    return declared;
  }
}

/** `bearerAuth` + `Token` → `{{bearerAuthToken}}`, the reference and the variable it declares. */
function credentialVar(ctx: OasContext, schemeName: string, role: string): string {
  const words = schemeName.replace(/[^A-Za-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
  // `JWT` reads as `jwt`, not `jWT`; an acronym is one word, not a run of initials.
  const flatten = (word: string) => (word === word.toUpperCase() ? word.toLowerCase() : word);
  const head = words.length ? flatten(words[0]) : "auth";
  const rest = words
    .slice(1)
    .map(flatten)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  const name = `${head.charAt(0).toLowerCase()}${head.slice(1)}${rest.join("")}${role}`;
  ctx.credentials.add(name);
  return `{{${name}}}`;
}

/**
 * The auth block for one security requirement, with its credential pointed at a variable.
 *
 * `@ApiBearerAuth()` on a controller writes `security` onto every operation, and each one imports
 * as its own auth block — fifteen endpoints, fifteen empty token fields, fillable only one at a
 * time. Aiming them all at a single variable is what makes the import sendable after one paste.
 * The variable itself is declared empty and only in the environment, so nothing is invented here
 * and no credential is ever written into a collection that gets exported or shared.
 */
function oasSecurityAuth(ctx: OasContext, requirements: unknown): AuthConfig | null {
  const first = objs(requirements)[0];
  if (!first) return null;
  const schemeName = Object.keys(first)[0];
  if (!schemeName) return null;
  const store = ctx.swagger
    ? ctx.doc.securityDefinitions
    : isObj(ctx.doc.components)
      ? ctx.doc.components.securitySchemes
      : undefined;
  const scheme = deref(ctx, isObj(store) ? store[schemeName] : undefined);
  if (!isObj(scheme)) return null;

  const userPass = (type: "basic" | "digest") => {
    const auth = defaultAuth(type);
    auth[type] = {
      username: credentialVar(ctx, schemeName, "Username"),
      password: credentialVar(ctx, schemeName, "Password"),
    };
    return auth;
  };
  const bearer = () => {
    const auth = defaultAuth("bearer");
    auth.bearer = { token: credentialVar(ctx, schemeName, "Token") };
    return auth;
  };

  const type = str(scheme.type).toLowerCase();
  if (type === "basic") return userPass("basic");
  if (type === "http") {
    const httpScheme = str(scheme.scheme).toLowerCase();
    if (httpScheme === "basic") return userPass("basic");
    if (httpScheme === "digest") return userPass("digest");
    if (httpScheme === "bearer") return bearer();
    ctx.warnings.push(`HTTP auth scheme "${httpScheme}" isn't supported.`);
    return null;
  }
  if (type === "apikey") {
    const where = str(scheme.in).toLowerCase();
    if (where === "cookie") {
      ctx.warnings.push(`API key in a cookie isn't supported (${schemeName}); imported as a header.`);
    }
    const auth = defaultAuth("apikey");
    auth.apikey = {
      key: str(scheme.name),
      value: credentialVar(ctx, schemeName, "Key"),
      addTo: where === "query" ? "query" : "header",
    };
    return auth;
  }
  if (type === "oauth2") {
    const auth = defaultAuth("oauth2");
    const flows = isObj(scheme.flows) ? scheme.flows : null;
    if (flows) {
      const [flowName, flowRaw] = Object.entries(flows)[0] ?? [];
      const flow = isObj(flowRaw) ? flowRaw : {};
      auth.oauth2.grantType =
        flowName === "clientCredentials"
          ? "client_credentials"
          : flowName === "password"
            ? "password"
            : flowName === "implicit"
              ? "implicit"
              : "authorization_code";
      auth.oauth2.accessTokenUrl = str(flow.tokenUrl);
      auth.oauth2.authUrl = str(flow.authorizationUrl);
      auth.oauth2.scope = isObj(flow.scopes) ? Object.keys(flow.scopes).join(" ") : "";
    } else {
      const flowName = str(scheme.flow);
      auth.oauth2.grantType =
        flowName === "application"
          ? "client_credentials"
          : flowName === "password"
            ? "password"
            : flowName === "implicit"
              ? "implicit"
              : "authorization_code";
      auth.oauth2.accessTokenUrl = str(scheme.tokenUrl);
      auth.oauth2.authUrl = str(scheme.authorizationUrl);
      auth.oauth2.scope = isObj(scheme.scopes) ? Object.keys(scheme.scopes).join(" ") : "";
    }
    return auth;
  }
  ctx.warnings.push(`Security scheme "${schemeName}" (${type || "unknown"}) isn't supported.`);
  return null;
}

function oasBody(ctx: OasContext, operation: Json, bodyParams: Json[], spec: ApiRequestSpec): void {
  if (ctx.swagger) {
    const bodyParam = bodyParams.find((p) => str(p.in) === "body");
    if (bodyParam) {
      const example = bodyParam.schema !== undefined
        ? synthesize(ctx, bodyParam.schema, new Set(), 0)
        : undefined;
      spec.body.mode = "raw";
      spec.body.rawLanguage = "json";
      spec.body.raw = example === undefined ? "" : JSON.stringify(example, null, 2);
      if (!headerValue(spec.headers, "content-type")) {
        spec.headers.push(kv("Content-Type", str(arr(operation.consumes)[0]) || "application/json"));
      }
      return;
    }
    const formParams = bodyParams.filter((p) => str(p.in) === "formData");
    if (formParams.length) {
      const consumes = arr(operation.consumes).map((c) => str(c));
      const multipart = consumes.some((c) => c.includes("multipart"));
      const rows = formParams.map((p) =>
        kv(str(p.name), str(p.type) === "file" ? "" : oasParamExample(ctx, p), {
          description: str(p.description),
          type: str(p.type) === "file" ? "file" : "text",
        }),
      );
      spec.body.mode = multipart ? "formdata" : "urlencoded";
      if (multipart) spec.body.formdata = rows;
      else spec.body.urlencoded = rows;
    }
    return;
  }

  const requestBody = deref(ctx, operation.requestBody);
  if (!isObj(requestBody) || !isObj(requestBody.content)) return;
  const content = requestBody.content;
  const preferred =
    Object.keys(content).find((ct) => ct.includes("json")) ??
    Object.keys(content).find((ct) => ct.includes("x-www-form-urlencoded")) ??
    Object.keys(content).find((ct) => ct.includes("multipart")) ??
    Object.keys(content)[0];
  if (!preferred) return;
  const media = isObj(content[preferred]) ? (content[preferred] as Json) : {};
  const example = oasMediaExample(ctx, media);

  if (!headerValue(spec.headers, "content-type")) {
    spec.headers.push(kv("Content-Type", preferred));
  }
  if (preferred.includes("multipart") || preferred.includes("x-www-form-urlencoded")) {
    const schema = deref(ctx, media.schema);
    const properties = isObj(schema) && isObj(schema.properties) ? schema.properties : {};
    const rows = Object.entries(properties).map(([key, value]) => {
      const prop = deref(ctx, value);
      const isFile = isObj(prop) && str(prop.format) === "binary";
      return kv(key, isFile ? "" : scalarText(synthesize(ctx, prop, new Set(), 0)), {
        type: isFile ? "file" : "text",
        description: isObj(prop) ? str(prop.description) : "",
      });
    });
    spec.body.mode = preferred.includes("multipart") ? "formdata" : "urlencoded";
    if (preferred.includes("multipart")) spec.body.formdata = rows;
    else spec.body.urlencoded = rows;
    return;
  }
  if (preferred.includes("octet-stream") || preferred.startsWith("image/")) {
    spec.body.mode = "binary";
    return;
  }
  spec.body.mode = "raw";
  spec.body.rawLanguage = languageFor(preferred, "");
  spec.body.raw =
    example === undefined
      ? ""
      : typeof example === "string"
        ? example
        : JSON.stringify(example, null, 2);
}

/** Only the codes an API actually documents; anything else keeps an empty status text. */
const REASON_PHRASES: Record<string, string> = {
  "200": "OK",
  "201": "Created",
  "202": "Accepted",
  "203": "Non-Authoritative Information",
  "204": "No Content",
  "206": "Partial Content",
  "301": "Moved Permanently",
  "302": "Found",
  "303": "See Other",
  "304": "Not Modified",
  "307": "Temporary Redirect",
  "308": "Permanent Redirect",
  "400": "Bad Request",
  "401": "Unauthorized",
  "402": "Payment Required",
  "403": "Forbidden",
  "404": "Not Found",
  "405": "Method Not Allowed",
  "406": "Not Acceptable",
  "408": "Request Timeout",
  "409": "Conflict",
  "410": "Gone",
  "412": "Precondition Failed",
  "413": "Payload Too Large",
  "415": "Unsupported Media Type",
  "422": "Unprocessable Entity",
  "429": "Too Many Requests",
  "500": "Internal Server Error",
  "501": "Not Implemented",
  "502": "Bad Gateway",
  "503": "Service Unavailable",
  "504": "Gateway Timeout",
};

function renderExampleBody(value: unknown): string {
  if (value === undefined || value === null) return "";
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

/**
 * The body of one documented response.
 *
 * One media type per status code — the JSON one when there is one, otherwise whichever came
 * first. Taking every media type of every code would bury a five-response CRUD endpoint under
 * fifteen rows for no extra information, since they describe the same payload twice over.
 */
function oasResponseBody(
  ctx: OasContext,
  response: Json,
  operation: Json,
): { body: string; contentType: string } {
  if (ctx.swagger) {
    // Swagger 2 keeps literal examples in `examples`, keyed by MIME, and the shape in `schema`.
    const examples = isObj(response.examples) ? response.examples : null;
    const literalKey = examples
      ? (Object.keys(examples).find((m) => m.includes("json")) ?? Object.keys(examples)[0])
      : undefined;
    if (examples && literalKey !== undefined) {
      return { body: renderExampleBody(examples[literalKey]), contentType: literalKey };
    }
    if (response.schema === undefined) return { body: "", contentType: "" };
    const produces = arr(operation.produces).map((p) => str(p));
    const contentType = produces.find((p) => p.includes("json")) ?? produces[0] ?? "application/json";
    return {
      body: renderExampleBody(synthesize(ctx, response.schema, new Set(), 0)),
      contentType,
    };
  }

  const content = isObj(response.content) ? response.content : null;
  if (!content) return { body: "", contentType: "" };
  const preferred = Object.keys(content).find((ct) => ct.includes("json")) ?? Object.keys(content)[0];
  if (preferred === undefined) return { body: "", contentType: "" };
  const media = isObj(content[preferred]) ? (content[preferred] as Json) : {};
  return { body: renderExampleBody(oasMediaExample(ctx, media)), contentType: preferred };
}

/**
 * Documented responses, as the saved examples that hang under a request in the tree.
 *
 * This is the half of the spec a request alone throws away: what the endpoint answers. The body
 * comes out of the same `oasMediaExample`/`synthesize` pair the request body uses, so a documented
 * example wins over a schema skeleton here exactly as it does there.
 *
 * `default` is skipped. It means "every code not listed", which has no status to file it under,
 * and a row labelled `default` sitting next to `200` reads as a second real response.
 */
function oasExamples(ctx: OasContext, operation: Json): SavedExample[] {
  const responses = deref(ctx, operation.responses);
  if (!isObj(responses)) return [];

  const out: SavedExample[] = [];
  for (const [code, raw] of Object.entries(responses)) {
    const status = Number.parseInt(code, 10);
    if (!Number.isFinite(status) || status < 100 || status > 599) continue;
    const response = deref(ctx, raw);
    if (!isObj(response)) continue;

    const { body, contentType } = oasResponseBody(ctx, response, operation);
    const headers: KeyValue[] = [];
    if (contentType) headers.push(kv("Content-Type", contentType));
    if (isObj(response.headers)) {
      for (const [name, headerRaw] of Object.entries(response.headers)) {
        const header = deref(ctx, headerRaw);
        if (!isObj(header)) continue;
        headers.push(
          kv(name, oasParamExample(ctx, header), { description: str(header.description) }),
        );
      }
    }

    const reason = REASON_PHRASES[code] ?? "";
    const description = str(response.description);
    out.push({
      id: crypto.randomUUID(),
      name: description ? `${code} · ${description}` : `${code} ${reason}`.trim(),
      status,
      statusText: reason,
      headers,
      body,
    });
  }
  return out;
}

function importOpenApi(doc: Json, warnings: string[], options: ImportOptions): ImportResult {
  const ctx: OasContext = {
    doc,
    swagger: typeof doc.swagger === "string",
    warnings,
    examples: options.includeExamples !== false,
    sourceUrl: options.sourceUrl ?? "",
    credentials: new Set(),
  };
  const info = isObj(doc.info) ? doc.info : {};
  const collection = emptyCollection(str(info.title) || "Imported API");
  collection.description = str(info.description);

  const serverUrl = oasBaseUrl(ctx);
  if (serverUrl) collection.variables.push(variable("baseUrl", serverUrl));

  const globalAuth = oasSecurityAuth(ctx, doc.security);
  collection.auth = globalAuth;

  if (objs(doc.servers).length > 1) {
    warnings.push("Only the first server was imported; the others are available in the spec.");
  }

  const folders = new Map<string, ImportedItem[]>();
  const paths = isObj(doc.paths) ? doc.paths : {};
  for (const [path, pathItemRaw] of Object.entries(paths)) {
    const pathItem = deref(ctx, pathItemRaw);
    if (!isObj(pathItem)) continue;
    const sharedParams = objs(pathItem.parameters).map((p) => deref(ctx, p)).filter(isObj);

    for (const method of OAS_METHODS) {
      const operation = pathItem[method];
      if (!isObj(operation)) continue;

      const spec = defaultRequestSpec("http");
      spec.method = method.toUpperCase();
      spec.description = str(operation.description) || str(operation.summary);

      const params = new Map<string, Json>();
      for (const p of [...sharedParams, ...objs(operation.parameters).map((p) => deref(ctx, p)).filter(isObj)]) {
        params.set(`${str(p.in)}:${str(p.name)}`, p);
      }

      const cookies: string[] = [];
      const bodyParams: Json[] = [];
      let urlPath = path;
      for (const param of params.values()) {
        const name = str(param.name);
        if (!name) continue;
        const where = str(param.in);
        const example = oasParamExample(ctx, param);
        const description = str(param.description);
        switch (where) {
          case "path":
            // `{id}` is OpenAPI's syntax; ours is `:id`.
            urlPath = urlPath.replace(`{${name}}`, `:${name}`);
            spec.pathVars.push(kv(name, example, { description }));
            break;
          case "query":
            spec.params.push(kv(name, example, { description, enabled: param.required === true }));
            break;
          case "header":
            spec.headers.push(kv(name, example, { description }));
            break;
          case "cookie":
            cookies.push(`${name}=${example}`);
            break;
          default:
            bodyParams.push(param);
        }
      }
      if (cookies.length) spec.headers.push(kv("Cookie", cookies.join("; ")));

      spec.url = `${serverUrl ? "{{baseUrl}}" : ""}${urlPath.startsWith("/") ? "" : "/"}${urlPath}`;
      oasBody(ctx, operation, bodyParams, spec);

      if (operation.security !== undefined) {
        spec.auth = oasSecurityAuth(ctx, operation.security) ?? defaultAuth("none");
      }

      if (ctx.examples) spec.examples = oasExamples(ctx, operation);

      const name = str(operation.summary) || str(operation.operationId) || `${spec.method} ${path}`;
      const tag = str(arr(operation.tags)[0]) || path.split("/").filter(Boolean)[0] || "default";
      const bucket = folders.get(tag) ?? [];
      bucket.push(requestItem(name, spec));
      folders.set(tag, bucket);
    }
  }

  const tagDescriptions = new Map<string, string>();
  for (const tag of objs(doc.tags)) tagDescriptions.set(str(tag.name), str(tag.description));

  for (const [name, items] of folders) {
    collection.items.push({
      kind: "folder",
      name,
      description: tagDescriptions.get(name) ?? "",
      auth: null,
      preScript: "",
      postScript: "",
      items,
    });
  }

  return {
    format: "openapi",
    collections: [collection],
    environments: oasEnvironments(serverUrl, ctx.credentials),
    warnings,
  };
}

/**
 * The environment the import is sendable from: where the host lives, and where the token goes.
 *
 * `baseUrl` is deliberately in both scopes. Collection scope is the default the requests were
 * imported with, environment scope is what wins over it (`VARIABLE_SCOPE_ORDER`), so moving a whole
 * import to another stage is picking a different environment rather than rewriting a variable you
 * then have to remember to put back — and deleting the environment leaves the import still working.
 *
 * Credentials are only here, never on the collection, for two reasons. An empty variable is still a
 * definition, so the same key in both scopes would mean the environment's blank shadows whatever
 * was typed on the collection — a 401 with a token clearly visible one panel over. And a secret
 * belongs in the scope that is per-stage and stays out of the collection you export or share.
 *
 * Named for the host, because that is precisely what differs when one description is imported for
 * two stages — two environments carrying the API's own name would tell you nothing.
 */
function oasEnvironments(
  baseUrl: string,
  credentials: Set<string>,
): { name: string; variables: ApiVariable[] }[] {
  if (!baseUrl) return [];
  let host: string;
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    return []; /* a base we could not make absolute is not a stage anyone can switch to */
  }
  if (!host) return [];
  return [
    {
      name: host,
      variables: [
        variable("baseUrl", baseUrl),
        ...[...credentials].map((key) => variable(key, "", { secret: true })),
      ],
    },
  ];
}

// ---------------------------------------------------------------------------
// HAR
// ---------------------------------------------------------------------------

function importHar(doc: Json, warnings: string[]): ImportResult {
  const log = isObj(doc.log) ? doc.log : {};
  const collection = emptyCollection("HAR import");
  const byHost = new Map<string, ImportedItem[]>();

  for (const entry of objs(log.entries)) {
    const request = isObj(entry.request) ? entry.request : null;
    if (!request) continue;
    const rawUrl = str(request.url);
    if (!rawUrl) continue;

    const spec = defaultRequestSpec("http");
    spec.method = (str(request.method) || "GET").toUpperCase();
    const split = splitQuery(rawUrl);
    spec.url = split.url;
    spec.params = Array.isArray(request.queryString)
      ? objs(request.queryString).map((p) => kv(str(p.name), str(p.value)))
      : split.params;
    spec.headers = objs(request.headers)
      // HTTP/2 pseudo-headers are transport detail, not something to replay.
      .filter((h) => !str(h.name).startsWith(":"))
      .map((h) => kv(str(h.name), str(h.value)));

    const postData = isObj(request.postData) ? request.postData : null;
    if (postData) {
      const mime = str(postData.mimeType);
      const params = objs(postData.params);
      if (params.length && mime.includes("multipart")) {
        spec.body.mode = "formdata";
        spec.body.formdata = params.map((p) =>
          str(p.fileName)
            ? kv(str(p.name), "", { type: "file", src: str(p.fileName) })
            : kv(str(p.name), decodeSafe(str(p.value))),
        );
      } else if (params.length) {
        spec.body.mode = "urlencoded";
        spec.body.urlencoded = params.map((p) => kv(str(p.name), decodeSafe(str(p.value))));
      } else if (str(postData.text)) {
        spec.body.mode = "raw";
        spec.body.raw = str(postData.text);
        spec.body.rawLanguage = languageFor(mime, spec.body.raw);
      }
    }

    const response = isObj(entry.response) ? entry.response : null;
    const content = response && isObj(response.content) ? response.content : null;
    if (response && content && str(content.text) && str(content.encoding) !== "base64") {
      spec.examples.push({
        id: crypto.randomUUID(),
        name: str(response.statusText) || `${num(response.status, 0)}`,
        status: num(response.status, 0),
        statusText: str(response.statusText),
        headers: objs(response.headers)
          .filter((h) => !str(h.name).startsWith(":"))
          .map((h) => kv(str(h.name), str(h.value))),
        body: str(content.text),
      });
    }

    const host = hostOf(rawUrl) || "requests";
    const bucket = byHost.get(host) ?? [];
    bucket.push(requestItem(nameFromUrl(spec.method, spec.url), spec));
    byHost.set(host, bucket);
  }

  if (!byHost.size) {
    warnings.push("The HAR file contains no requests.");
    return { format: "har", collections: [], environments: [], warnings };
  }
  for (const [host, items] of byHost) {
    collection.items.push({
      kind: "folder",
      name: host,
      description: "",
      auth: null,
      preScript: "",
      postScript: "",
      items,
    });
  }
  return { format: "har", collections: [collection], environments: [], warnings };
}

// ---------------------------------------------------------------------------
// Insomnia v4
// ---------------------------------------------------------------------------

function insomniaAuth(node: unknown, warnings: string[]): AuthConfig | null {
  if (!isObj(node)) return null;
  const type = str(node.type);
  if (!type || type === "none" || node.disabled === true) return null;
  switch (type) {
    case "basic": {
      const auth = defaultAuth("basic");
      auth.basic = { username: str(node.username), password: str(node.password) };
      return auth;
    }
    case "digest": {
      const auth = defaultAuth("digest");
      auth.digest = { username: str(node.username), password: str(node.password) };
      return auth;
    }
    case "bearer": {
      const auth = defaultAuth("bearer");
      auth.bearer = { token: str(node.token) };
      if (str(node.prefix) && str(node.prefix) !== "Bearer") {
        warnings.push(`Bearer prefix "${str(node.prefix)}" isn't configurable; "Bearer" is used.`);
      }
      return auth;
    }
    case "apikey": {
      const auth = defaultAuth("apikey");
      auth.apikey = {
        key: str(node.key),
        value: str(node.value),
        addTo: str(node.addTo) === "queryParams" ? "query" : "header",
      };
      return auth;
    }
    case "iam": {
      const auth = defaultAuth("awsv4");
      auth.awsv4 = {
        accessKey: str(node.accessKeyId),
        secretKey: str(node.secretAccessKey),
        sessionToken: str(node.sessionToken),
        region: str(node.region),
        service: str(node.service),
      };
      return auth;
    }
    case "oauth2": {
      const auth = defaultAuth("oauth2");
      const grant = str(node.grantType);
      auth.oauth2 = {
        ...auth.oauth2,
        grantType:
          grant === "client_credentials" || grant === "password" || grant === "implicit"
            ? grant
            : "authorization_code",
        authUrl: str(node.authorizationUrl),
        accessTokenUrl: str(node.accessTokenUrl),
        clientId: str(node.clientId),
        clientSecret: str(node.clientSecret),
        scope: str(node.scope),
        state: str(node.state),
        username: str(node.username),
        password: str(node.password),
        redirectUri: str(node.redirectUrl) || auth.oauth2.redirectUri,
        audience: str(node.audience),
        resource: str(node.resource),
        clientAuth: str(node.credentialsInBody) === "true" ? "body" : "header",
        accessToken: str(node.accessToken),
        refreshToken: str(node.refreshToken),
      };
      return auth;
    }
    default:
      warnings.push(`Insomnia auth type "${type}" isn't supported.`);
      return null;
  }
}

function insomniaBody(spec: ApiRequestSpec, node: unknown): void {
  if (!isObj(node)) return;
  const mime = str(node.mimeType);
  const params = objs(node.params);
  if (mime.includes("graphql")) {
    const parsed = parseJsonSafe(str(node.text));
    const payload = isObj(parsed) ? parsed : {};
    spec.protocol = "graphql";
    spec.body.mode = "graphql";
    spec.body.graphql = {
      query: str(payload.query),
      variables:
        typeof payload.variables === "string"
          ? payload.variables
          : JSON.stringify(payload.variables ?? {}, null, 2),
      operationName: str(payload.operationName),
    };
    return;
  }
  if (mime.includes("multipart")) {
    spec.body.mode = "formdata";
    spec.body.formdata = params.map((p) =>
      str(p.type) === "file" || str(p.fileName)
        ? kv(str(p.name), "", { type: "file", src: str(p.fileName), enabled: p.disabled !== true })
        : kv(str(p.name), str(p.value), { enabled: p.disabled !== true }),
    );
    return;
  }
  if (mime.includes("x-www-form-urlencoded")) {
    spec.body.mode = "urlencoded";
    spec.body.urlencoded = params.map((p) =>
      kv(str(p.name), str(p.value), { enabled: p.disabled !== true }),
    );
    return;
  }
  if (mime.includes("octet-stream")) {
    spec.body.mode = "binary";
    spec.body.binaryPath = str(node.fileName);
    return;
  }
  const text = str(node.text);
  if (!text && !mime) return;
  spec.body.mode = "raw";
  spec.body.raw = text;
  spec.body.rawLanguage = languageFor(mime, text);
}

/**
 * Insomnia writes a variable as Nunjucks over the environment object: `{{ _.baseUrl }}`. CodeFlow's
 * are `{{baseUrl}}`, so without this every imported URL kept a reference nothing could resolve.
 * Tags (`{% uuid %}`, `{% response … %}`) have no counterpart and stay as written.
 */
function insomniaTemplate(text: string): string {
  return text.replace(/\{\{\s*_\.([A-Za-z0-9_$][\w$.-]*)\s*\}\}/g, "{{$1}}");
}

/** `insomniaTemplate` over every string of a value, scripts excepted — they're JavaScript. */
function insomniaTemplates<T>(value: T, key = ""): T {
  if (typeof value === "string") {
    return (key === "preScript" || key === "postScript" ? value : insomniaTemplate(value)) as unknown as T;
  }
  if (Array.isArray(value)) return value.map((item) => insomniaTemplates(item)) as unknown as T;
  if (isObj(value)) {
    const out: Json = {};
    for (const [name, item] of Object.entries(value)) out[name] = insomniaTemplates(item, name);
    return out as T;
  }
  return value;
}

function insomniaHeaders(v: unknown): KeyValue[] {
  return objs(v).map((h) =>
    kv(str(h.name), str(h.value), { description: str(h.description), enabled: h.disabled !== true }),
  );
}

/** Folder headers apply to every request beneath them; a CodeFlow folder has none of its own, so
 * they are copied down, the request's own winning on a clash. */
function withInheritedHeaders(own: KeyValue[], inherited: KeyValue[]): KeyValue[] {
  const names = new Set(own.map((h) => h.key.toLowerCase()));
  return [
    ...inherited.filter((h) => !names.has(h.key.toLowerCase())).map((h) => ({ ...h, id: crypto.randomUUID() })),
    ...own,
  ];
}

/** The request shape v4 and v5 share, read from either one's field names. */
function insomniaRequest(
  input: {
    name: string;
    method: unknown;
    url: unknown;
    parameters: unknown;
    headers: unknown;
    pathParameters: unknown;
    description: unknown;
    preScript: unknown;
    postScript: unknown;
    authentication: unknown;
    body: unknown;
    followRedirects: boolean | null;
    protocol: ApiProtocol;
    inheritedHeaders: KeyValue[];
  },
  warnings: string[],
): ImportedItem {
  const spec = defaultRequestSpec(input.protocol);
  spec.method = (str(input.method) || "GET").toUpperCase();
  const split = splitQuery(str(input.url));
  spec.url = split.url;
  spec.params = [
    ...split.params,
    ...objs(input.parameters).map((p) =>
      kv(str(p.name), str(p.value), { description: str(p.description), enabled: p.disabled !== true }),
    ),
  ];
  spec.headers = withInheritedHeaders(insomniaHeaders(input.headers), input.inheritedHeaders);
  spec.pathVars = objs(input.pathParameters).map((p) => kv(str(p.name), str(p.value)));
  spec.description = str(input.description);
  spec.preScript = str(input.preScript);
  spec.postScript = str(input.postScript);
  spec.auth = insomniaAuth(input.authentication, warnings) ?? defaultAuth("inherit");
  insomniaBody(spec, input.body);
  if (input.followRedirects !== null) spec.settings.followRedirects = input.followRedirects;
  return requestItem(input.name || nameFromUrl(spec.method, spec.url), insomniaTemplates(spec));
}

function insomniaVariables(data: unknown): ApiVariable[] {
  if (!isObj(data)) return [];
  return Object.entries(data).map(([key, value]) =>
    variable(key, insomniaTemplate(typeof value === "string" ? value : JSON.stringify(value))),
  );
}

function importInsomnia(doc: Json, warnings: string[]): ImportResult {
  if (str(doc.type).includes("insomnia.rest/5")) return importInsomniaV5(doc, warnings);

  const resources = objs(doc.resources);
  const sortKey = (r: Json) => num(r.metaSortKey, 0);
  const byParent = new Map<string, Json[]>();
  const workspaces: Json[] = [];
  const environments: { name: string; variables: ApiVariable[] }[] = [];

  for (const resource of resources) {
    const type = str(resource._type);
    if (type === "workspace") {
      workspaces.push(resource);
      continue;
    }
    if (type === "environment") {
      const variables = insomniaVariables(resource.data);
      if (variables.length) {
        environments.push({ name: str(resource.name) || "Environment", variables });
      }
      continue;
    }
    if (type !== "request" && type !== "request_group") continue;
    const parent = str(resource.parentId);
    const bucket = byParent.get(parent) ?? [];
    bucket.push(resource);
    byParent.set(parent, bucket);
  }

  const build = (parentId: string, depth: number, inherited: KeyValue[]): ImportedItem[] => {
    if (depth > 32) return [];
    const children = (byParent.get(parentId) ?? []).slice().sort((a, b) => sortKey(a) - sortKey(b));
    return children.map((resource): ImportedItem => {
      if (str(resource._type) === "request_group") {
        return {
          kind: "folder",
          name: str(resource.name) || "Folder",
          description: str(resource.description),
          auth: insomniaTemplates(insomniaAuth(resource.authentication, warnings)),
          preScript: str(resource.preRequestScript),
          postScript: str(resource.afterResponseScript),
          items: build(str(resource._id), depth + 1, [...inherited, ...insomniaHeaders(resource.headers)]),
        };
      }
      return insomniaRequest(
        {
          name: str(resource.name),
          method: resource.method,
          url: resource.url,
          parameters: resource.parameters,
          headers: resource.headers,
          pathParameters: resource.pathParameters,
          description: resource.description,
          preScript: resource.preRequestScript,
          postScript: resource.afterResponseScript,
          authentication: resource.authentication,
          body: resource.body,
          followRedirects: resource.settingFollowRedirects === "off" ? false : null,
          protocol: "http",
          inheritedHeaders: inherited,
        },
        warnings,
      );
    });
  };

  const collections: ImportedCollection[] = [];
  for (const workspace of workspaces) {
    const collection = emptyCollection(str(workspace.name) || "Insomnia import");
    collection.description = str(workspace.description);
    collection.items = build(str(workspace._id), 0, []);
    if (collection.items.length) collections.push(collection);
  }

  // Exports trimmed to a single folder carry no workspace resource; the orphans still matter.
  const claimed = new Set<string>();
  const markClaimed = (items: Json[]) => {
    for (const item of items) claimed.add(str(item._id));
  };
  for (const workspace of workspaces) markClaimed(byParent.get(str(workspace._id)) ?? []);
  const orphans = resources.filter(
    (r) =>
      (str(r._type) === "request" || str(r._type) === "request_group") &&
      !claimed.has(str(r._id)) &&
      !byParent.has(str(r.parentId)),
  );
  if (!collections.length && orphans.length) {
    const collection = emptyCollection("Insomnia import");
    for (const orphan of orphans) collection.items.push(...build(str(orphan.parentId), 0, []));
    if (collection.items.length) collections.push(collection);
  }

  if (!collections.length && !environments.length) {
    warnings.push("The Insomnia export contains no requests.");
  }
  return { format: "insomnia", collections, environments, warnings };
}

// ---------------------------------------------------------------------------
// Insomnia v5
// ---------------------------------------------------------------------------

/**
 * Insomnia 10+'s export: YAML, `type: collection.insomnia.rest/5.0`, the tree nested in
 * `collection` (a folder is a node with `children`) instead of v4's flat `resources` list linked by
 * `parentId`. A design document (`spec.insomnia.rest/5.0`) carries the same `collection` beside its
 * API description, and an environment export (`environment.insomnia.rest/5.0`) only environments.
 */
function importInsomniaV5(doc: Json, warnings: string[]): ImportResult {
  const kind = str(doc.type);
  const meta = isObj(doc.meta) ? doc.meta : {};
  const environments = insomniaV5Environments(doc.environments);

  const collection = emptyCollection(str(doc.name) || "Insomnia import");
  collection.description = str(meta.description);
  collection.items = insomniaV5Items(objs(doc.collection), [], warnings, 0);
  if (kind.startsWith("spec.") && isObj(doc.spec)) {
    warnings.push("The design document's API description was not imported — only its requests.");
  }

  const collections = collection.items.length ? [collection] : [];
  if (!collections.length && !environments.length) warnings.push("The Insomnia export contains no requests.");
  return { format: "insomnia", collections, environments, warnings };
}

function insomniaV5Items(nodes: Json[], inherited: KeyValue[], warnings: string[], depth: number): ImportedItem[] {
  if (depth > 32) return [];
  const sortKey = (node: Json) => num(isObj(node.meta) ? node.meta.sortKey : undefined, 0);
  return nodes
    .slice()
    .sort((a, b) => sortKey(a) - sortKey(b))
    .flatMap((node): ImportedItem[] => {
      const meta = isObj(node.meta) ? node.meta : {};
      const scripts = isObj(node.scripts) ? node.scripts : {};
      const name = str(node.name);
      if (Array.isArray(node.children)) {
        if (isObj(node.environment) && Object.keys(node.environment).length > 0) {
          warnings.push(`Folder variables aren't supported ("${name}"); they were not imported.`);
        }
        return [
          {
            kind: "folder",
            name: name || "Folder",
            description: str(meta.description),
            auth: insomniaTemplates(insomniaAuth(node.authentication, warnings)),
            preScript: str(scripts.preRequest),
            postScript: str(scripts.afterResponse),
            items: insomniaV5Items(
              objs(node.children),
              [...inherited, ...insomniaHeaders(node.headers)],
              warnings,
              depth + 1,
            ),
          },
        ];
      }
      const id = str(meta.id);
      if (id.startsWith("greq_") || "protoMethodName" in node) {
        warnings.push(`gRPC request "${name}" can't be imported from Insomnia; recreate it from its .proto.`);
        return [];
      }
      if (node.url === undefined) return [];
      const settings = isObj(node.settings) ? node.settings : {};
      return [
        insomniaRequest(
          {
            name,
            method: node.method,
            url: node.url,
            parameters: node.parameters,
            headers: node.headers,
            pathParameters: node.pathParameters,
            description: meta.description,
            preScript: scripts.preRequest,
            postScript: scripts.afterResponse,
            authentication: node.authentication,
            body: node.body,
            followRedirects:
              settings.followRedirects === "off" ? false : settings.followRedirects === "on" ? true : null,
            protocol: id.startsWith("ws-req_") ? "websocket" : "http",
            inheritedHeaders: inherited,
          },
          warnings,
        ),
      ];
    });
}

/** Sub-environments inherit from the base one in Insomnia; here each arrives with the base merged
 * under it, so picking one gives the same values it had there. */
function insomniaV5Environments(v: unknown): { name: string; variables: ApiVariable[] }[] {
  if (!isObj(v)) return [];
  const base = isObj(v.data) ? v.data : {};
  const subs = objs(v.subEnvironments);
  if (subs.length === 0) {
    const variables = insomniaVariables(base);
    return variables.length ? [{ name: str(v.name) || "Base Environment", variables }] : [];
  }
  return subs.map((sub) => ({
    name: str(sub.name) || "Environment",
    variables: insomniaVariables({ ...base, ...(isObj(sub.data) ? sub.data : {}) }),
  }));
}

// ---------------------------------------------------------------------------
// Bruno
// ---------------------------------------------------------------------------

/** One block of a `.bru` file: `name { key: value }`, a text block, or `name [ a, b ]`. */
export type BruBlock =
  | { kind: "dict"; entries: BruEntry[] }
  | { kind: "text"; text: string }
  | { kind: "list"; items: string[] };

interface BruEntry {
  key: string;
  value: string;
  enabled: boolean;
}

/** Blocks whose body is text rather than `key: value` lines. */
const BRU_TEXT_BLOCK =
  /^(?:body(?::(?:json|text|xml|sparql|graphql(?::vars)?))?|script:(?:pre-request|post-response)|tests|docs)$/;

const BRU_METHODS = ["get", "post", "put", "delete", "patch", "options", "head", "connect", "trace"];

/** The fence Bruno puts around a multi-line value. */
const BRU_FENCE = "'".repeat(3);

/** Content lines are written two spaces in; take exactly that back off, so indentation inside a
 * JSON body or a script survives. */
function bruDedent(lines: string[], by = 2): string {
  const prefix = " ".repeat(by);
  const text = lines.map((line) => (line.startsWith(prefix) ? line.slice(by) : line.trimStart())).join("\n");
  return text.replace(/\n+$/, "");
}

/**
 * Bruno's `.bru` markup. A block opens with `name {` (or `name [`) at the start of a line and
 * closes at a line that is exactly `}` (`]`) — content is always indented, which is what lets a
 * JSON body's own braces sit inside one.
 */
export function parseBru(text: string): Map<string, BruBlock> {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks = new Map<string, BruBlock>();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const inline = /^([A-Za-z][\w:.-]*)\s*\[(.*)\]\s*$/.exec(line);
    if (inline) {
      blocks.set(inline[1], { kind: "list", items: bruListItems([inline[2]]) });
      i += 1;
      continue;
    }
    const open = /^([A-Za-z][\w:.-]*)\s*([{[])\s*$/.exec(line);
    if (!open) {
      i += 1;
      continue;
    }
    const [, name, bracket] = open;
    const close = bracket === "{" ? "}" : "]";
    let end = i + 1;
    while (end < lines.length && lines[end].trimEnd() !== close) end += 1;
    const body = lines.slice(i + 1, end);
    if (bracket === "[") blocks.set(name, { kind: "list", items: bruListItems(body) });
    else if (BRU_TEXT_BLOCK.test(name)) blocks.set(name, { kind: "text", text: bruDedent(body) });
    else blocks.set(name, { kind: "dict", entries: bruDictEntries(body) });
    i = end + 1;
  }
  return blocks;
}

function bruListItems(lines: string[]): string[] {
  return lines
    .flatMap((line) => line.split(","))
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

function bruDictEntries(lines: string[]): BruEntry[] {
  const entries: BruEntry[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    let rest = lines[i].trim();
    if (rest === "") continue;
    const enabled = !rest.startsWith("~");
    if (!enabled) rest = rest.slice(1);
    let key: string;
    let value: string;
    if (rest.startsWith('"')) {
      // A quoted key may hold a colon of its own.
      const closing = rest.indexOf('"', 1);
      key = rest.slice(1, closing < 0 ? rest.length : closing);
      const after = closing < 0 ? "" : rest.slice(closing + 1);
      value = after.replace(/^\s*:\s?/, "");
    } else {
      const colon = rest.indexOf(":");
      if (colon < 0) continue;
      key = rest.slice(0, colon).trim();
      value = rest.slice(colon + 1).trim();
    }
    if (value === BRU_FENCE) {
      // A multi-line value, fenced and indented one more level than its key.
      const start = i + 1;
      let end = start;
      while (end < lines.length && lines[end].trim() !== BRU_FENCE) end += 1;
      value = bruDedent(lines.slice(start, end), 4);
      i = end;
    }
    entries.push({ key, value: value.trim(), enabled });
  }
  return entries;
}

function bruDict(blocks: Map<string, BruBlock>, name: string): BruEntry[] {
  const block = blocks.get(name);
  return block?.kind === "dict" ? block.entries : [];
}

function bruText(blocks: Map<string, BruBlock>, name: string): string {
  const block = blocks.get(name);
  return block?.kind === "text" ? block.text : "";
}

function bruList(blocks: Map<string, BruBlock>, name: string): string[] {
  const block = blocks.get(name);
  return block?.kind === "list" ? block.items : [];
}

function bruField(blocks: Map<string, BruBlock>, block: string, key: string): string {
  return bruDict(blocks, block).find((entry) => entry.key === key)?.value ?? "";
}

/** `@file(a.png|b.png) @contentType(image/png)` → the first path. */
function bruFilePath(value: string): string {
  const match = /@file\(([^)]*)\)/.exec(value);
  return match ? (match[1].split("|")[0] ?? "").trim() : value;
}

/**
 * Bruno's auth, from either the `.bru` fields (`access_token_url`) or the JSON export's
 * (`accessTokenUrl`) — `pick` tries each spelling.
 */
function brunoAuth(mode: string, fields: Record<string, unknown>, warnings: string[]): AuthConfig {
  const pick = (...names: string[]) => {
    for (const name of names) {
      const value = fields[name];
      if (value !== undefined && value !== null) return str(value);
    }
    return "";
  };
  switch (mode) {
    case "":
    case "inherit":
      return defaultAuth("inherit");
    case "none":
      return defaultAuth("none");
    case "basic": {
      const auth = defaultAuth("basic");
      auth.basic = { username: pick("username"), password: pick("password") };
      return auth;
    }
    case "digest": {
      const auth = defaultAuth("digest");
      auth.digest = { username: pick("username"), password: pick("password") };
      return auth;
    }
    case "bearer": {
      const auth = defaultAuth("bearer");
      auth.bearer = { token: pick("token") };
      return auth;
    }
    case "apikey": {
      const auth = defaultAuth("apikey");
      auth.apikey = {
        key: pick("key"),
        value: pick("value"),
        addTo: pick("placement") === "queryparams" ? "query" : "header",
      };
      return auth;
    }
    case "awsv4": {
      const auth = defaultAuth("awsv4");
      auth.awsv4 = {
        accessKey: pick("accessKeyId"),
        secretKey: pick("secretAccessKey"),
        sessionToken: pick("sessionToken"),
        region: pick("region"),
        service: pick("service"),
      };
      return auth;
    }
    case "oauth2": {
      const auth = defaultAuth("oauth2");
      const grant = pick("grant_type", "grantType", "flow");
      const pkce = pick("pkce") === "true";
      const grantType: OAuth2GrantType =
        grant === "authorization_code"
          ? pkce
            ? "authorization_code_pkce"
            : "authorization_code"
          : grant === "password" || grant === "implicit"
            ? grant
            : "client_credentials";
      auth.oauth2 = {
        ...auth.oauth2,
        grantType,
        authUrl: pick("authorization_url", "authorizationUrl"),
        accessTokenUrl: pick("access_token_url", "accessTokenUrl"),
        clientId: pick("client_id", "clientId"),
        clientSecret: pick("client_secret", "clientSecret"),
        scope: pick("scope"),
        state: pick("state"),
        username: pick("username"),
        password: pick("password"),
        redirectUri: pick("callback_url", "callbackUrl") || auth.oauth2.redirectUri,
        clientAuth: pick("credentials_placement", "credentialsPlacement") === "body" ? "body" : "header",
        headerPrefix: pick("token_header_prefix", "tokenHeaderPrefix") || "Bearer",
        addTo: pick("token_placement", "tokenPlacement") === "url" ? "query" : "header",
      };
      return auth;
    }
    default:
      warnings.push(`Bruno auth mode "${mode}" isn't supported; the request was left with no auth.`);
      return defaultAuth("none");
  }
}

/** A `.bru` file's auth: the mode, then the block holding that mode's fields. */
function bruAuth(blocks: Map<string, BruBlock>, mode: string, warnings: string[]): AuthConfig {
  const fields: Record<string, unknown> = {};
  for (const entry of bruDict(blocks, `auth:${mode}`)) fields[entry.key] = entry.value;
  return brunoAuth(mode, fields, warnings);
}

function bruKeyValues(entries: BruEntry[]): KeyValue[] {
  return entries.map((entry) => kv(entry.key, entry.value, { enabled: entry.enabled }));
}

/** Post-response script and tests both run after the response here; Bruno keeps them apart. */
function joinScripts(...parts: string[]): string {
  return parts.filter((part) => part.trim() !== "").join("\n\n");
}

const BRUNO_SCRIPT_WARNING =
  "Bruno scripts and tests use Bruno's own API (bru, req, res). They were imported as written; port them to pm.* before running them.";

interface BrunoRequestInput {
  name: string;
  type: string;
  method: string;
  url: string;
  /** `null` when the source had no query table, so the URL's own query is used instead. */
  query: KeyValue[] | null;
  pathVars: KeyValue[];
  headers: KeyValue[];
  auth: AuthConfig;
  bodyMode: string;
  body: {
    json: string;
    text: string;
    xml: string;
    formUrlEncoded: KeyValue[];
    multipart: KeyValue[];
    graphqlQuery: string;
    graphqlVariables: string;
    file: string;
  };
  preScript: string;
  postScript: string;
  docs: string;
  assertions: ApiAssertion[];
}

function brunoRequest(input: BrunoRequestInput, inherited: KeyValue[]): ImportedItem {
  const graphql = input.type === "graphql" || input.bodyMode === "graphql";
  const spec = defaultRequestSpec(graphql ? "graphql" : "http");
  spec.method = (input.method || "GET").toUpperCase();
  const split = splitQuery(input.url);
  spec.url = split.url;
  spec.params = input.query ?? split.params;
  spec.pathVars = input.pathVars;
  spec.headers = withInheritedHeaders(input.headers, inherited);
  spec.auth = input.auth;
  spec.preScript = input.preScript;
  spec.postScript = input.postScript;
  spec.description = input.docs;
  if (input.assertions.length > 0) spec.assertions = input.assertions;
  const body = input.body;
  switch (input.bodyMode) {
    case "json":
      spec.body.mode = "raw";
      spec.body.raw = body.json;
      spec.body.rawLanguage = "json";
      break;
    case "xml":
      spec.body.mode = "raw";
      spec.body.raw = body.xml;
      spec.body.rawLanguage = "xml";
      break;
    case "text":
      spec.body.mode = "raw";
      spec.body.raw = body.text;
      spec.body.rawLanguage = "text";
      break;
    case "formUrlEncoded":
    case "form-urlencoded":
      spec.body.mode = "urlencoded";
      spec.body.urlencoded = body.formUrlEncoded;
      break;
    case "multipartForm":
    case "multipart-form":
      spec.body.mode = "formdata";
      spec.body.formdata = body.multipart;
      break;
    case "graphql":
      spec.body.mode = "graphql";
      spec.body.graphql = { query: body.graphqlQuery, variables: body.graphqlVariables, operationName: "" };
      break;
    case "file":
      spec.body.mode = "binary";
      spec.body.binaryPath = body.file;
      break;
    default:
      break;
  }
  return requestItem(input.name || nameFromUrl(spec.method, spec.url), spec);
}

/** Folders by `seq` then name, ahead of requests by `seq` — Bruno's own sidebar order. */
function sortBruno<T extends { folder: boolean; seq: number; name: string }>(entries: T[]): T[] {
  return entries.slice().sort((a, b) => {
    if (a.folder !== b.folder) return a.folder ? -1 : 1;
    return a.seq - b.seq || a.name.localeCompare(b.name);
  });
}

/** What a Bruno request can carry that has no place here — said, not dropped silently. */
function noteBrunoExtras(name: string, hasVars: boolean, warnings: string[]): void {
  if (hasVars) warnings.push(`Request variables on "${name}" aren't supported; they were not imported.`);
}

/** Bruno's no-code assertions as ours; the ones with no equivalent are counted out loud. */
function brunoAssertions(
  name: string,
  rows: { name: string; value: string; enabled: boolean }[],
  warnings: string[],
): ApiAssertion[] {
  const mapped = rows.map((row) => bruToAssertion(row.name, row.value, row.enabled));
  const lost = mapped.filter((row) => row === null).length;
  if (lost > 0) warnings.push(`${lost} assertion(s) on "${name}" were not imported; write them as pm.test in its tests.`);
  return mapped.filter((row) => row !== null);
}

// ----- the JSON export -----

function brunoJsonKeyValues(v: unknown): KeyValue[] {
  return objs(v).map((row) =>
    kv(str(row.name), str(row.value), { enabled: row.enabled !== false, description: str(row.description) }),
  );
}

function brunoJsonAuth(v: unknown, warnings: string[]): AuthConfig | null {
  if (!isObj(v)) return null;
  const mode = str(v.mode);
  const fields = isObj(v[mode]) ? (v[mode] as Json) : {};
  return brunoAuth(mode, fields, warnings);
}

function brunoJsonScripts(request: Json): { pre: string; post: string } {
  const script = isObj(request.script) ? request.script : {};
  return { pre: str(script.req), post: joinScripts(str(script.res), str(request.tests)) };
}

function brunoJsonItems(
  nodes: Json[],
  inherited: KeyValue[],
  warnings: string[],
  depth: number,
  seen: { scripts: boolean },
): ImportedItem[] {
  if (depth > 32) return [];
  const entries = nodes.map((node) => ({
    node,
    folder: str(node.type) === "folder",
    seq: num(node.seq ?? (isObj(node.root) && isObj(node.root.meta) ? node.root.meta.seq : undefined), 0),
    name: str(node.name),
  }));
  return sortBruno(entries).flatMap(({ node, folder, name }): ImportedItem[] => {
    if (folder) {
      const root = isObj(node.root) ? node.root : {};
      const request = isObj(root.request) ? root.request : {};
      const scripts = brunoJsonScripts(request);
      if (scripts.pre || scripts.post) seen.scripts = true;
      return [
        {
          kind: "folder",
          name: name || "Folder",
          description: str(root.docs),
          auth: brunoJsonAuth(request.auth, warnings),
          preScript: scripts.pre,
          postScript: scripts.post,
          items: brunoJsonItems(
            objs(node.items),
            [...inherited, ...brunoJsonKeyValues(request.headers)],
            warnings,
            depth + 1,
            seen,
          ),
        },
      ];
    }
    const type = str(node.type);
    if (type !== "http-request" && type !== "graphql-request") {
      warnings.push(`Bruno ${type || "item"} "${name}" can't be imported.`);
      return [];
    }
    const request = isObj(node.request) ? node.request : {};
    const params = objs(request.params);
    const body = isObj(request.body) ? request.body : {};
    const graphql = isObj(body.graphql) ? body.graphql : {};
    const files = objs(body.file);
    const scripts = brunoJsonScripts(request);
    if (scripts.pre || scripts.post) seen.scripts = true;
    const vars = isObj(request.vars) ? request.vars : {};
    noteBrunoExtras(
      name,
      objs(vars.req).length > 0 || objs(vars.res).length > 0,
      warnings,
    );
    return [
      brunoRequest(
        {
          name,
          type: type === "graphql-request" ? "graphql" : "http",
          method: str(request.method),
          url: str(request.url),
          query: brunoJsonKeyValues(params.filter((p) => str(p.type) !== "path")),
          pathVars: brunoJsonKeyValues(params.filter((p) => str(p.type) === "path")),
          headers: brunoJsonKeyValues(request.headers),
          auth: brunoJsonAuth(request.auth, warnings) ?? defaultAuth("inherit"),
          bodyMode: str(body.mode),
          body: {
            json: str(body.json),
            text: str(body.text),
            xml: str(body.xml),
            formUrlEncoded: brunoJsonKeyValues(body.formUrlEncoded),
            multipart: objs(body.multipartForm).map((row) => {
              const file = str(row.type) === "file";
              const value = Array.isArray(row.value) ? str(row.value[0]) : str(row.value);
              return kv(str(row.name), file ? "" : value, {
                enabled: row.enabled !== false,
                type: file ? "file" : "text",
                src: file ? value : "",
              });
            }),
            graphqlQuery: str(graphql.query),
            graphqlVariables: str(graphql.variables),
            file: str((files.find((f) => f.selected !== false) ?? {}).filePath),
          },
          preScript: scripts.pre,
          postScript: scripts.post,
          docs: str(request.docs),
          assertions: brunoAssertions(
            name,
            objs(request.assertions).map((a) => ({ name: str(a.name), value: str(a.value), enabled: a.enabled !== false })),
            warnings,
          ),
        },
        inherited,
      ),
    ];
  });
}

/** Bruno's "Export collection" JSON: the whole tree in one document, environments included. */
function importBrunoJson(doc: Json, warnings: string[]): ImportResult {
  const root = isObj(doc.root) ? doc.root : {};
  const request = isObj(root.request) ? root.request : {};
  const config = isObj(doc.brunoConfig) ? doc.brunoConfig : {};
  const collection = emptyCollection(str(doc.name) || str(config.name) || "Bruno import");
  collection.description = str(root.docs);
  const auth = brunoJsonAuth(request.auth, warnings);
  // The top of the chain has nothing above it to inherit from.
  collection.auth = auth?.type === "inherit" ? null : auth;
  const scripts = brunoJsonScripts(request);
  collection.preScript = scripts.pre;
  collection.postScript = scripts.post;
  const vars = isObj(request.vars) ? request.vars : {};
  collection.variables = objs(vars.req).map((row) =>
    variable(str(row.name), str(row.value), { enabled: row.enabled !== false }),
  );
  const seen = { scripts: scripts.pre !== "" || scripts.post !== "" };
  collection.items = brunoJsonItems(objs(doc.items), brunoJsonKeyValues(request.headers), warnings, 0, seen);
  if (seen.scripts) warnings.push(BRUNO_SCRIPT_WARNING);

  const environments = objs(doc.environments).map((env) => ({
    name: str(env.name) || "Environment",
    variables: objs(env.variables).map((row) =>
      variable(str(row.name), str(row.value), { enabled: row.enabled !== false, secret: row.secret === true }),
    ),
  }));
  return { format: "bruno", collections: [collection], environments, warnings };
}

// ----- a folder of .bru files -----

function bruRequestFrom(
  blocks: Map<string, BruBlock>,
  fallbackName: string,
  warnings: string[],
): { item: ImportedItem | null; seq: number; scripts: boolean } {
  const type = bruField(blocks, "meta", "type") || "http";
  const name = bruField(blocks, "meta", "name") || fallbackName;
  const seq = num(bruField(blocks, "meta", "seq"), 0);
  if (type !== "http" && type !== "graphql") {
    warnings.push(`Bruno ${type} request "${name}" can't be imported.`);
    return { item: null, seq, scripts: false };
  }
  const method = BRU_METHODS.find((candidate) => blocks.has(candidate));
  if (!method) return { item: null, seq, scripts: false };
  const query = blocks.has("params:query")
    ? bruDict(blocks, "params:query")
    : blocks.has("query")
      ? bruDict(blocks, "query")
      : null;
  const preScript = bruText(blocks, "script:pre-request");
  const postScript = joinScripts(bruText(blocks, "script:post-response"), bruText(blocks, "tests"));
  noteBrunoExtras(
    name,
    bruDict(blocks, "vars:pre-request").length > 0 || bruDict(blocks, "vars:post-response").length > 0,
    warnings,
  );
  const item = brunoRequest(
    {
      name,
      type,
      method,
      url: bruField(blocks, method, "url"),
      query: query === null ? null : bruKeyValues(query),
      pathVars: bruKeyValues(bruDict(blocks, "params:path")),
      headers: bruKeyValues(bruDict(blocks, "headers")),
      auth: bruAuth(blocks, bruField(blocks, method, "auth"), warnings),
      bodyMode: bruField(blocks, method, "body"),
      body: {
        json: bruText(blocks, "body:json"),
        text: bruText(blocks, "body:text"),
        xml: bruText(blocks, "body:xml"),
        formUrlEncoded: bruKeyValues(bruDict(blocks, "body:form-urlencoded")),
        multipart: bruDict(blocks, "body:multipart-form").map((entry) => {
          const file = entry.value.startsWith("@file(");
          return kv(entry.key, file ? "" : entry.value, {
            enabled: entry.enabled,
            type: file ? "file" : "text",
            src: file ? bruFilePath(entry.value) : "",
          });
        }),
        graphqlQuery: bruText(blocks, "body:graphql"),
        graphqlVariables: bruText(blocks, "body:graphql:vars"),
        file: bruFilePath(bruDict(blocks, "body:file").find((entry) => entry.enabled)?.value ?? ""),
      },
      preScript,
      postScript,
      docs: bruText(blocks, "docs"),
      assertions: brunoAssertions(
        name,
        bruDict(blocks, "assert").map((entry) => ({ name: entry.key, value: entry.value, enabled: entry.enabled })),
        warnings,
      ),
    },
    [],
  );
  return { item, seq, scripts: preScript !== "" || postScript !== "" };
}

/** A folder's (or the collection's) own settings: `folder.bru` / `collection.bru`. */
function bruSettings(blocks: Map<string, BruBlock> | undefined, warnings: string[]) {
  if (!blocks) {
    return { auth: null, pre: "", post: "", docs: "", headers: [] as KeyValue[], seq: 0, name: "" };
  }
  const mode = bruField(blocks, "auth", "mode");
  return {
    auth: mode === "" ? null : bruAuth(blocks, mode, warnings),
    pre: bruText(blocks, "script:pre-request"),
    post: joinScripts(bruText(blocks, "script:post-response"), bruText(blocks, "tests")),
    docs: bruText(blocks, "docs"),
    headers: bruKeyValues(bruDict(blocks, "headers")),
    seq: num(bruField(blocks, "meta", "seq"), 0),
    name: bruField(blocks, "meta", "name"),
  };
}

function parentDir(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

/**
 * A Bruno collection as it lives on disk: a folder of `.bru` files, one per request, with
 * `bruno.json` naming it, `collection.bru` holding its collection-wide settings, a `folder.bru` in
 * any subfolder that has some, and `environments/*.bru`. A single `.bru` pasted or dropped on its
 * own arrives here too, as a one-request collection.
 *
 * Paths are relative to the collection folder and `/`-separated (see `api_read_collection_dir`).
 */
export function importBrunoFolder(files: { path: string; text: string }[], folderName = ""): ImportResult {
  const warnings: string[] = [];
  const config = parseJsonSafe(files.find((file) => file.path === "bruno.json")?.text ?? "");
  const byDir = new Map<string, { path: string; blocks: Map<string, BruBlock> }[]>();
  const environments: { name: string; variables: ApiVariable[] }[] = [];
  const folderBlocks = new Map<string, Map<string, BruBlock>>();
  let collectionBlocks: Map<string, BruBlock> | undefined;

  for (const file of files) {
    if (!file.path.endsWith(".bru")) continue;
    const blocks = parseBru(file.text);
    const dir = parentDir(file.path);
    const base = file.path.slice(file.path.lastIndexOf("/") + 1);
    if (dir === "" && base === "collection.bru") {
      collectionBlocks = blocks;
    } else if (base === "folder.bru") {
      folderBlocks.set(dir, blocks);
    } else if (dir === "environments") {
      const secret = new Set(bruList(blocks, "vars:secret"));
      const plain = bruDict(blocks, "vars");
      environments.push({
        name: base.replace(/\.bru$/, ""),
        variables: [
          ...plain.map((entry) =>
            variable(entry.key, entry.value, { enabled: entry.enabled, secret: secret.has(entry.key) }),
          ),
          // Bruno keeps a secret's value out of the file, so only its name arrives.
          ...[...secret]
            .filter((key) => !plain.some((entry) => entry.key === key))
            .map((key) => variable(key, "", { secret: true })),
        ],
      });
    } else {
      const bucket = byDir.get(dir) ?? [];
      bucket.push({ path: file.path, blocks });
      byDir.set(dir, bucket);
    }
  }

  const root = bruSettings(collectionBlocks, warnings);
  const collection = emptyCollection((isObj(config) ? str(config.name) : "") || folderName || "Bruno import");
  collection.description = root.docs;
  collection.auth = root.auth?.type === "inherit" ? null : root.auth;
  collection.preScript = root.pre;
  collection.postScript = root.post;
  if (collectionBlocks) {
    collection.variables = bruDict(collectionBlocks, "vars:pre-request").map((entry) =>
      variable(entry.key, entry.value, { enabled: entry.enabled }),
    );
  }
  let scripts = root.pre !== "" || root.post !== "";

  // Every directory holding a request, or a `folder.bru`, is a folder — and so is each one above it.
  const dirs = new Set<string>();
  for (const dir of [...byDir.keys(), ...folderBlocks.keys()]) {
    for (let at = dir; at !== ""; at = parentDir(at)) dirs.add(at);
  }

  const build = (dir: string, inherited: KeyValue[], depth: number): ImportedItem[] => {
    if (depth > 32) return [];
    const entries: { folder: boolean; seq: number; name: string; item: ImportedItem }[] = [];
    for (const child of dirs) {
      if (parentDir(child) !== dir) continue;
      const settings = bruSettings(folderBlocks.get(child), warnings);
      if (settings.pre !== "" || settings.post !== "") scripts = true;
      const name = settings.name || child.slice(child.lastIndexOf("/") + 1);
      entries.push({
        folder: true,
        seq: settings.seq,
        name,
        item: {
          kind: "folder",
          name,
          description: settings.docs,
          auth: settings.auth,
          preScript: settings.pre,
          postScript: settings.post,
          items: build(child, [...inherited, ...settings.headers], depth + 1),
        },
      });
    }
    for (const file of byDir.get(dir) ?? []) {
      const fallback = file.path.slice(file.path.lastIndexOf("/") + 1).replace(/\.bru$/, "");
      const request = bruRequestFrom(file.blocks, fallback, warnings);
      if (!request.item || request.item.kind !== "request") continue;
      if (request.scripts) scripts = true;
      request.item.spec.headers = withInheritedHeaders(request.item.spec.headers, inherited);
      entries.push({ folder: false, seq: request.seq, name: request.item.name, item: request.item });
    }
    return sortBruno(entries).map((entry) => entry.item);
  };

  collection.items = build("", root.headers, 0);
  if (scripts) warnings.push(BRUNO_SCRIPT_WARNING);
  if (collection.items.length === 0 && environments.length === 0) warnings.push("No Bruno requests were found.");
  return {
    format: "bruno",
    collections: collection.items.length > 0 ? [collection] : [],
    environments,
    warnings: [...new Set(warnings)],
  };
}

// ----- OpenCollection (Bruno's YAML collections) -----

interface OcRequest {
  item: ImportedItem | null;
  seq: number;
  scripts: boolean;
}

/** `[{ name, value, disabled }]` — the shape every OpenCollection table has. */
function ocKeyValues(v: unknown): KeyValue[] {
  return objs(v).map((row) =>
    kv(str(row.name), scalarText(row.value), { enabled: row.disabled !== true, description: str(row.description) }),
  );
}

function ocAuth(v: unknown, warnings: string[]): AuthConfig | null {
  if (typeof v === "string") return v === "" ? null : brunoAuth(v, {}, warnings);
  if (!isObj(v)) return null;
  const mode = str(v.type) || str(v.mode);
  return brunoAuth(mode, v, warnings);
}

/** Scripts live in a list of `{ type, code }`; `tests` and `after-response` both run afterwards. */
function ocScripts(node: unknown): { pre: string; post: string } {
  const list = objs(isObj(node) ? node.scripts : undefined);
  const code = (...types: string[]) =>
    list
      .filter((script) => types.includes(str(script.type)))
      .map((script) => str(script.code))
      .join("\n\n");
  return { pre: code("before-request"), post: joinScripts(code("after-response"), code("tests")) };
}

function ocRequest(doc: Json, fallbackName: string, warnings: string[]): OcRequest {
  const info = isObj(doc.info) ? doc.info : {};
  const type = str(info.type) || "http";
  const name = str(info.name) || fallbackName;
  const seq = num(info.seq, 0);
  if (type !== "http" && type !== "graphql") {
    warnings.push(`Bruno ${type} request "${name}" can't be imported.`);
    return { item: null, seq, scripts: false };
  }
  const block = isObj(doc[type]) ? (doc[type] as Json) : isObj(doc.http) ? doc.http : {};
  const params = objs(block.params);
  const queryParams = params.filter((p) => str(p.type) !== "path");
  const body = isObj(block.body) ? block.body : {};
  const data = body.data;
  const text = typeof data === "string" ? data : "";
  const rows = Array.isArray(data) ? objs(data) : [];
  const bodyType = str(body.type);
  const scripts = ocScripts(isObj(doc.runtime) ? doc.runtime : undefined);
  const runtime = isObj(doc.runtime) ? doc.runtime : {};
  noteBrunoExtras(name, objs(runtime.vars).length > 0, warnings);
  const item = brunoRequest(
    {
      name,
      type,
      method: str(block.method),
      url: str(block.url),
      query: queryParams.length > 0 ? ocKeyValues(queryParams) : null,
      pathVars: ocKeyValues(params.filter((p) => str(p.type) === "path")),
      headers: ocKeyValues(block.headers),
      auth: ocAuth(block.auth, warnings) ?? defaultAuth("inherit"),
      bodyMode: bodyType,
      body: {
        json: text,
        text,
        xml: text,
        formUrlEncoded: ocKeyValues(rows),
        multipart: rows.map((row) => {
          const file = str(row.type) === "file";
          const value = Array.isArray(row.value) ? str(row.value[0]) : str(row.value);
          return kv(str(row.name), file ? "" : value, {
            enabled: row.disabled !== true,
            type: file ? "file" : "text",
            src: file ? value : "",
          });
        }),
        graphqlQuery: str(body.query) || (type === "graphql" ? text : ""),
        graphqlVariables: str(body.variables),
        file: str(rows[0]?.filePath ?? rows[0]?.path),
      },
      preScript: scripts.pre,
      postScript: scripts.post,
      docs: typeof doc.docs === "string" ? doc.docs : str(isObj(doc.docs) ? doc.docs.content : ""),
      assertions: brunoAssertions(
        name,
        objs(runtime.assertions).map((a) => ({
          name: str(a.expression) || str(a.name),
          value: a.operator === undefined ? str(a.value) : `${str(a.operator)} ${scalarText(a.value)}`.trim(),
          enabled: a.disabled !== true && a.enabled !== false,
        })),
        warnings,
      ),
    },
    [],
  );
  return { item, seq, scripts: scripts.pre !== "" || scripts.post !== "" };
}

function ocEnvironment(doc: Json, fallbackName: string): { name: string; variables: ApiVariable[] } {
  return {
    name: str(doc.name) || fallbackName,
    variables: objs(doc.variables).map((row) =>
      variable(str(row.name), scalarText(isObj(row.value) ? row.value.data : row.value), {
        enabled: row.disabled !== true && row.enabled !== false,
        secret: row.secret === true,
      }),
    ),
  };
}

/** One request, pasted or opened on its own: a one-request collection, like a lone `.bru`. */
function importOpenCollectionRequest(doc: Json, warnings: string[]): ImportResult {
  const request = ocRequest(doc, "Request", warnings);
  if (request.scripts) warnings.push(BRUNO_SCRIPT_WARNING);
  const collection = emptyCollection("Bruno import");
  if (request.item) collection.items = [request.item];
  if (collection.items.length === 0) warnings.push("No Bruno requests were found.");
  return {
    format: "bruno",
    collections: collection.items.length > 0 ? [collection] : [],
    environments: [],
    warnings: [...new Set(warnings)],
  };
}

function ocItems(nodes: Json[], warnings: string[], depth: number, seen: { scripts: boolean }): ImportedItem[] {
  if (depth > 32) return [];
  const entries: { folder: boolean; seq: number; name: string; item: ImportedItem }[] = [];
  for (const node of nodes) {
    const info = isObj(node.info) ? node.info : {};
    if (str(info.type) === "folder" || Array.isArray(node.items)) {
      const name = str(info.name) || "Folder";
      const scripts = ocScripts(isObj(node.request) ? node.request : node.runtime);
      if (scripts.pre || scripts.post) seen.scripts = true;
      entries.push({
        folder: true,
        seq: num(info.seq, 0),
        name,
        item: {
          kind: "folder",
          name,
          description: typeof node.docs === "string" ? node.docs : "",
          auth: ocAuth(isObj(node.request) ? node.request.auth : undefined, warnings),
          preScript: scripts.pre,
          postScript: scripts.post,
          items: ocItems(objs(node.items), warnings, depth + 1, seen),
        },
      });
      continue;
    }
    const request = ocRequest(node, "Request", warnings);
    if (request.scripts) seen.scripts = true;
    if (request.item) entries.push({ folder: false, seq: request.seq, name: request.item.name, item: request.item });
  }
  return sortBruno(entries).map((entry) => entry.item);
}

/** A bundled OpenCollection document: the whole collection in one YAML/JSON file. */
function importOpenCollectionDoc(doc: Json, warnings: string[]): ImportResult {
  const info = isObj(doc.info) ? doc.info : {};
  const collection = emptyCollection(str(info.name) || "Bruno import");
  const seen = { scripts: false };
  collection.items = ocItems(objs(doc.items), warnings, 0, seen);
  if (seen.scripts) warnings.push(BRUNO_SCRIPT_WARNING);
  const environments = objs(doc.environments).map((env) => ocEnvironment(env, "Environment"));
  if (collection.items.length === 0 && environments.length === 0) warnings.push("No Bruno requests were found.");
  return {
    format: "bruno",
    collections: collection.items.length > 0 ? [collection] : [],
    environments,
    warnings: [...new Set(warnings)],
  };
}

/**
 * A Bruno 3 collection as it lives on disk: `opencollection.yml` at the root, one `.yml` per
 * request, a `folder.yml` in subfolders that have settings, `environments/*.yml`.
 */
export async function importOpenCollectionFolder(
  files: { path: string; text: string }[],
  folderName = "",
): Promise<ImportResult> {
  const warnings: string[] = [];
  const { parse: parseYaml } = await import("yaml");
  const read = (file: { path: string; text: string }): Json | null => {
    try {
      const doc = parseYaml(file.text, { maxAliasCount: 1000 });
      return isObj(doc) ? doc : null;
    } catch {
      warnings.push(`${file.path} isn't valid YAML; it was skipped.`);
      return null;
    }
  };
  const byDir = new Map<string, { path: string; doc: Json }[]>();
  const folderDocs = new Map<string, Json>();
  const environments: { name: string; variables: ApiVariable[] }[] = [];
  let root: Json = {};

  for (const file of files) {
    if (!/\.ya?ml$/i.test(file.path)) continue;
    const doc = read(file);
    if (!doc) continue;
    const dir = parentDir(file.path);
    const base = file.path.slice(file.path.lastIndexOf("/") + 1);
    if (dir === "" && /^opencollection\.ya?ml$/i.test(base)) root = doc;
    else if (/^folder\.ya?ml$/i.test(base)) folderDocs.set(dir, doc);
    else if (dir === "environments") environments.push(ocEnvironment(doc, base.replace(/\.ya?ml$/i, "")));
    else if (isObj(doc.info)) {
      const bucket = byDir.get(dir) ?? [];
      bucket.push({ path: file.path, doc });
      byDir.set(dir, bucket);
    }
  }

  const info = isObj(root.info) ? root.info : {};
  const collection = emptyCollection(str(info.name) || folderName || "Bruno import");
  const rootRequest = isObj(root.request) ? root.request : {};
  collection.auth = ocAuth(rootRequest.auth, warnings);
  if (collection.auth?.type === "inherit") collection.auth = null;
  const rootScripts = ocScripts(rootRequest);
  collection.preScript = rootScripts.pre;
  collection.postScript = rootScripts.post;
  let scripts = rootScripts.pre !== "" || rootScripts.post !== "";

  const dirs = new Set<string>();
  for (const dir of [...byDir.keys(), ...folderDocs.keys()]) {
    for (let at = dir; at !== ""; at = parentDir(at)) dirs.add(at);
  }

  const build = (dir: string, depth: number): ImportedItem[] => {
    if (depth > 32) return [];
    const entries: { folder: boolean; seq: number; name: string; item: ImportedItem }[] = [];
    for (const child of dirs) {
      if (parentDir(child) !== dir) continue;
      const doc = folderDocs.get(child) ?? {};
      const folderInfo = isObj(doc.info) ? doc.info : {};
      const request = isObj(doc.request) ? doc.request : {};
      const own = ocScripts(request);
      if (own.pre !== "" || own.post !== "") scripts = true;
      const name = str(folderInfo.name) || child.slice(child.lastIndexOf("/") + 1);
      entries.push({
        folder: true,
        seq: num(folderInfo.seq, 0),
        name,
        item: {
          kind: "folder",
          name,
          description: typeof doc.docs === "string" ? doc.docs : "",
          auth: ocAuth(request.auth, warnings),
          preScript: own.pre,
          postScript: own.post,
          items: build(child, depth + 1),
        },
      });
    }
    for (const file of byDir.get(dir) ?? []) {
      const fallback = file.path.slice(file.path.lastIndexOf("/") + 1).replace(/\.ya?ml$/i, "");
      const request = ocRequest(file.doc, fallback, warnings);
      if (!request.item) continue;
      if (request.scripts) scripts = true;
      entries.push({ folder: false, seq: request.seq, name: request.item.name, item: request.item });
    }
    return sortBruno(entries).map((entry) => entry.item);
  };

  collection.items = build("", 0);
  if (scripts) warnings.push(BRUNO_SCRIPT_WARNING);
  if (collection.items.length === 0 && environments.length === 0) warnings.push("No Bruno requests were found.");
  return {
    format: "bruno",
    collections: collection.items.length > 0 ? [collection] : [],
    environments,
    warnings: [...new Set(warnings)],
  };
}

/** True when a folder read from disk holds a Bruno 3 (YAML) collection rather than `.bru` files. */
export function isOpenCollectionFolder(files: { path: string; text: string }[]): boolean {
  return files.some((file) => /^opencollection\.ya?ml$/i.test(file.path));
}

/** Either on-disk Bruno layout, whichever the folder holds. */
export async function importBrunoAnyFolder(
  files: { path: string; text: string }[],
  folderName = "",
): Promise<ImportResult> {
  return isOpenCollectionFolder(files) ? importOpenCollectionFolder(files, folderName) : importBrunoFolder(files, folderName);
}

type FolderFile = { path: string; text: string };

const BRUNO_ROOT_FILE = /(?:^|\/)(?:bruno\.json|opencollection\.ya?ml)$/i;

/**
 * Any folder picked or dropped on the import panel, as `api_read_collection_dir` reads it.
 *
 * Three shapes, in this order:
 * - **A Bruno collection** (`.bru` files, or a Bruno 3 YAML one) — read as before.
 * - **A folder holding Bruno collections** a level or more down — a repo with a `bruno/` folder,
 *   a folder of several collections. Each one is read from its own root and becomes its own
 *   collection; reading them from the folder picked turned the collection into a folder of
 *   itself and lost its environments.
 * - **A folder of exported documents** — Postman's bulk export, a few OpenAPI or Insomnia files.
 *   Each document is read on its own and the results are put together; files that are not a
 *   format the panel reads (a `package.json`) are skipped and counted.
 */
export async function importCollectionFolder(
  files: FolderFile[],
  folderName = "",
  options: ImportOptions = {},
): Promise<ImportResult> {
  const bruno = files.some((file) => /\.bru$/i.test(file.path) || BRUNO_ROOT_FILE.test(file.path));
  return bruno ? importBrunoCollections(files, folderName) : importDocumentFolder(files, options);
}

async function importBrunoCollections(files: FolderFile[], folderName: string): Promise<ImportResult> {
  const roots = [...new Set(files.filter((file) => BRUNO_ROOT_FILE.test(file.path)).map((file) => parentDir(file.path)))];
  // The folder picked is the collection (or nothing marks one): read it whole, as always.
  if (roots.length === 0 || roots.includes("")) return importBrunoAnyFolder(files, folderName);

  // Deepest first, so a file belongs to the nearest collection above it.
  roots.sort((a, b) => b.length - a.length);
  const byRoot = new Map<string, FolderFile[]>(roots.map((root) => [root, []]));
  let outside = 0;
  for (const file of files) {
    const root = roots.find((candidate) => file.path.startsWith(`${candidate}/`));
    if (root === undefined) {
      if (/\.bru$/i.test(file.path)) outside += 1;
      continue;
    }
    byRoot.get(root)!.push({ path: file.path.slice(root.length + 1), text: file.text });
  }

  const merged: ImportResult = { format: "bruno", collections: [], environments: [], warnings: [] };
  const parts: { name: string; result: ImportResult }[] = [];
  for (const root of [...roots].sort()) {
    const name = root.slice(root.lastIndexOf("/") + 1);
    parts.push({ name, result: await importBrunoAnyFolder(byRoot.get(root)!, name) });
  }
  const several = parts.filter((part) => part.result.collections.length > 0).length > 1;
  for (const { result } of parts) {
    merged.collections.push(...result.collections);
    // Several collections each bring their own «local»: the collection's name tells them apart.
    const owner = result.collections[0]?.name;
    merged.environments.push(
      ...result.environments.map((environment) =>
        several && owner ? { ...environment, name: `${owner} · ${environment.name}` } : environment,
      ),
    );
    merged.warnings.push(...result.warnings.filter((warning) => warning !== "No Bruno requests were found."));
  }
  if (outside > 0) merged.warnings.push(`${outside} .bru file(s) outside any collection (no bruno.json above them) were skipped.`);
  if (merged.collections.length === 0 && merged.environments.length === 0) merged.warnings.push("No Bruno requests were found.");
  merged.warnings = [...new Set(merged.warnings)];
  return merged;
}

async function importDocumentFolder(files: FolderFile[], options: ImportOptions): Promise<ImportResult> {
  const merged: ImportResult = { format: "postman", collections: [], environments: [], warnings: [] };
  const formats: ImportFormat[] = [];
  let skipped = 0;
  for (const file of files) {
    // `detectFormat` sniffs; a JSON that is no API document (a `package.json`) stops here.
    if (detectFormat(file.text) === null) {
      skipped += 1;
      continue;
    }
    const result = await importAny(file.text, options);
    if (result.collections.length === 0 && result.environments.length === 0) {
      skipped += 1;
      merged.warnings.push(...result.warnings.map((warning) => `${file.path}: ${warning}`));
      continue;
    }
    formats.push(result.format);
    merged.collections.push(...result.collections);
    merged.environments.push(...result.environments);
    merged.warnings.push(...result.warnings.map((warning) => `${file.path}: ${warning}`));
  }
  // What the scripts are recorded as coming from: the format most of the folder was.
  const tally = new Map<ImportFormat, number>();
  for (const format of formats) tally.set(format, (tally.get(format) ?? 0) + 1);
  merged.format = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "postman";
  if (formats.length === 0) {
    merged.warnings.push(
      files.length === 0
        ? "This folder holds no Bruno collection and no file the import reads (.json, .yaml, .har, .http)."
        : "None of the files in this folder is a collection, environment or API description the import reads.",
    );
  } else if (skipped > 0) {
    merged.warnings.push(`${skipped} file(s) in the folder were not an API document and were skipped.`);
  }
  merged.warnings = [...new Set(merged.warnings)];
  return merged;
}

// ---------------------------------------------------------------------------
// Native (round trip)
// ---------------------------------------------------------------------------

function importNative(doc: Json, warnings: string[]): ImportResult {
  const payload = doc as unknown as Partial<NativeExport>;
  const source = payload.collection;
  if (!isObj(source)) {
    warnings.push("The CodeFlow export has no collection.");
    return { format: "codeflow", collections: [], environments: [], warnings };
  }
  if (num(payload.version, 1) > 1) {
    warnings.push("This export was written by a newer version of CodeFlow; some fields were ignored.");
  }

  const folders = (payload.folders ?? []).filter(isObj);
  const requests = (payload.requests ?? []).filter(isObj);
  const collection: ImportedCollection = {
    name: str(source.name) || "Imported collection",
    description: str(source.description),
    auth: isObj(parseJsonSafe(str(source.auth))) ? (parseJsonSafe(str(source.auth)) as AuthConfig) : null,
    variables: nativeVariables(str(source.variables)),
    preScript: str(source.pre_script),
    postScript: str(source.post_script),
    items: [],
  };

  const build = (parentId: string | null, depth: number): ImportedItem[] => {
    if (depth > 32) return [];
    const nodes: { order: number; item: ImportedItem }[] = [];
    for (const folder of folders) {
      if ((folder.parent_id ?? null) !== parentId) continue;
      nodes.push({
        order: num(folder.sort_order, 0),
        item: {
          kind: "folder",
          name: str(folder.name) || "Folder",
          description: str(folder.description),
          auth: isObj(parseJsonSafe(str(folder.auth)))
            ? (parseJsonSafe(str(folder.auth)) as AuthConfig)
            : null,
          preScript: str(folder.pre_script),
          postScript: str(folder.post_script),
          items: build(str(folder.id), depth + 1),
        },
      });
    }
    for (const request of requests) {
      if ((request.folder_id ?? null) !== parentId) continue;
      const parsed = parseJsonSafe(str(request.spec));
      if (!isObj(parsed)) {
        warnings.push(`Request "${str(request.name)}" had an unreadable spec and was skipped.`);
        continue;
      }
      const protocol = str(request.protocol) as ApiProtocol;
      const spec: ApiRequestSpec = {
        ...defaultRequestSpec(protocol || "http"),
        ...(parsed as unknown as ApiRequestSpec),
      };
      nodes.push({
        order: num(request.sort_order, 0),
        item: requestItem(str(request.name) || "Request", spec),
      });
    }
    return nodes.sort((a, b) => a.order - b.order).map((n) => n.item);
  };

  collection.items = build(null, 0);
  return { format: "codeflow", collections: [collection], environments: [], warnings };
}

function nativeVariables(json: string): ApiVariable[] {
  const parsed = parseJsonSafe(json);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter(isObj)
    .map((v) =>
      variable(str(v.key), str(v.initialValue), {
        currentValue: str(v.currentValue),
        secret: v.secret === true,
        enabled: v.enabled !== false,
        description: str(v.description),
      }),
    );
}
