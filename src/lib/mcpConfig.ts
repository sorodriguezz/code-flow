/**
 * Reading and writing an MCP server's configuration the ways people actually have it: the JSON a
 * README shows (`.mcp.json` of Claude, Cursor or VS Code), a `claude mcp add …` line, a `.env`, a
 * command typed as one line, a URL — and back to JSON for the «JSON» view of the settings form.
 *
 * The old form had a field per shape and read each one strictly: arguments one per line (a JSON
 * array pasted in kept its quotes and commas), variables as `KEY=value` (a `KEY: "value",` line was
 * dropped without a word, so the server was saved without them). Everything here is lenient on
 * input, the way a person pastes, and exact on output.
 */

/** What a stored secret reads as, and what sending it back means: keep it. */
export const REDACTED = "•••";

export type McpTransport = "stdio" | "http" | "sse";
export type McpAuth = "none" | "token" | "headers" | "oauth";

/** One variable or header: `secret` values go to the keychain, the rest stay readable. */
export interface McpPair {
  key: string;
  value: string;
  secret: boolean;
}

/** The part of a server its configuration describes — no scope, models or switches. */
export interface McpSpec {
  name: string;
  transport: McpTransport;
  /** The command and its arguments as one line, quoted where an argument has a space. */
  commandLine: string;
  env: McpPair[];
  url: string;
  auth: McpAuth;
  /** `auth === "token"`: what goes after `Bearer `. `•••` keeps the stored header. */
  token: string;
  /** `auth === "headers"`. */
  headers: McpPair[];
}

export const EMPTY_SPEC: McpSpec = {
  name: "",
  transport: "stdio",
  commandLine: "",
  env: [],
  url: "",
  auth: "none",
  token: "",
  headers: [],
};

// ---------------------------------------------------------------------------------------------
// Secrets by name
// ---------------------------------------------------------------------------------------------

const SECRET_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|PWD|API[_-]?KEY|ACCESS[_-]?KEY|PRIVATE|CREDENTIAL|[_-]KEY$|^KEY$|AUTH|COOKIE|SAS|CONN(ECTION)?[_-]?STR)/i;

/** Whether a variable or header name says it holds a secret. */
export function isSecretName(name: string): boolean {
  return SECRET_NAME.test(name.trim());
}

// ---------------------------------------------------------------------------------------------
// Command lines
// ---------------------------------------------------------------------------------------------

/** An argument as a person pastes it from a JSON array: `"--yes",` → `--yes`. */
function cleanToken(token: string): string {
  return token.replace(/,+$/, "");
}

/**
 * A command line split the way a shell would: spaces separate, quotes group, a backslash escapes.
 * Commas a JSON array left behind are dropped, and a line that *is* a JSON array is read as one.
 */
export function splitCommandLine(line: string): string[] {
  const text = line.trim();
  if (text.startsWith("[")) {
    try {
      const parsed = parseLenientJson(text);
      if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
    } catch {
      // Not an array after all: split it as words.
    }
  }
  const out: string[] = [];
  let current = "";
  let quoted = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < text.length) current += text[++i];
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      quoted = true;
    } else if (ch === "\\" && i + 1 < text.length) {
      current += text[++i];
    } else if (/\s/.test(ch) || ch === "[" || ch === "]") {
      if (current || quoted) out.push(quoted ? current : cleanToken(current));
      current = "";
      quoted = false;
    } else if (ch === "," && quoted) {
      // `"--yes",` — the comma of a JSON array ends the quoted item.
      out.push(current);
      current = "";
      quoted = false;
    } else if (ch === "," && !current) {
      // A comma standing alone between items.
    } else {
      current += ch;
    }
  }
  if (current || quoted) out.push(quoted ? current : cleanToken(current));
  return out.filter((token) => token !== "");
}

/** The inverse of {@link splitCommandLine}: quotes only what needs it. */
/**
 * A command line written on Windows as macOS and Linux run it (`npx.cmd` → `npx`,
 * `cmd /c npx …` → `npx …`), or `null` when nothing changes. The backend makes the same change when
 * it starts the server (`mcp_registry::native_command`); this only lets the form say so.
 */
export function unixWords(words: string[]): string[] | null {
  if (words.length === 0) return null;
  const bare = (name: string) => {
    if (/[\\/]/.test(name)) return name;
    const match = /^(.+)\.(cmd|bat|exe)$/i.exec(name);
    return match ? match[1] : name;
  };
  const shell = words[0].toLowerCase();
  const out =
    (shell === "cmd" || shell === "cmd.exe") && words.length >= 2 && words[1].toLowerCase() === "/c"
      ? words.length >= 3
        ? [bare(words[2]), ...words.slice(3)]
        : words
      : [bare(words[0]), ...words.slice(1)];
  return out.length === words.length && out.every((word, index) => word === words[index]) ? null : out;
}

export function joinCommandLine(command: string, args: string[]): string {
  const quote = (word: string) => (word === "" || /[\s"'\\]/.test(word) ? `"${word.replace(/(["\\])/g, "\\$1")}"` : word);
  return [command, ...args].filter((word, index) => index > 0 || word !== "").map(quote).join(" ");
}

// ---------------------------------------------------------------------------------------------
// Variables
// ---------------------------------------------------------------------------------------------

const PAIR_LINE = /^\s*(?:export\s+)?["']?([A-Za-z_][\w.-]*)["']?\s*[:=]\s*(.*?)\s*,?\s*$/;

function unquote(value: string): string {
  const text = value.trim();
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try {
      return JSON.parse(text) as string;
    } catch {
      return text.slice(1, -1);
    }
  }
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1);
  return text;
}

/**
 * Variables from whatever was pasted: `KEY=value`, `KEY: "value",` (a JSON object's lines), a whole
 * JSON object, `export KEY=…`. Comments and braces are skipped. Secret by name.
 */
export function parsePairs(text: string, separator: "env" | "header" = "env"): McpPair[] {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = parseLenientJson(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return Object.entries(parsed as Record<string, unknown>).map(([key, value]) => ({
          key,
          value: typeof value === "string" ? value : JSON.stringify(value),
          secret: isSecretName(key),
        }));
      }
    } catch {
      // Line by line below.
    }
  }
  const out: McpPair[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith("#") || clean.startsWith("//") || /^[{}[\],]+$/.test(clean)) continue;
    // A header's own syntax is `Name: value`, and its name may hold dashes a variable cannot start with.
    const match = separator === "header" ? /^\s*["']?([^:="']+)["']?\s*[:=]\s*(.*?)\s*,?\s*$/.exec(clean) : PAIR_LINE.exec(clean);
    if (!match) continue;
    const key = match[1].trim();
    out.push({ key, value: unquote(match[2]), secret: isSecretName(key) });
  }
  return out;
}

/** Whether a paste into one variable's field is really several of them. */
export function looksLikeManyPairs(text: string): boolean {
  const lines = text.trim().split(/\r?\n/).filter((line) => line.trim());
  return lines.length > 1 || text.trim().startsWith("{") || PAIR_LINE.test(text.trim());
}

// ---------------------------------------------------------------------------------------------
// Lenient JSON — comments, trailing commas, and errors that say where
// ---------------------------------------------------------------------------------------------

export class JsonError extends Error {
  constructor(
    message: string,
    public line: number,
    public column: number,
  ) {
    super(message);
  }
}

/**
 * `JSON.parse` that also takes what README snippets carry — `//` and block comments, trailing
 * commas — and that says on which line it failed. WebKit's own message names no position at all,
 * which is all the old form had to offer.
 */
export function parseLenientJson(text: string): unknown {
  let at = 0;
  const where = (offset: number) => {
    const before = text.slice(0, offset);
    const line = before.split("\n").length;
    return { line, column: offset - before.lastIndexOf("\n") };
  };
  const fail = (message: string, offset = at): never => {
    const { line, column } = where(offset);
    throw new JsonError(message, line, column);
  };
  const skip = () => {
    for (;;) {
      while (at < text.length && /\s/.test(text[at])) at += 1;
      if (text.startsWith("//", at)) {
        while (at < text.length && text[at] !== "\n") at += 1;
      } else if (text.startsWith("/*", at)) {
        const end = text.indexOf("*/", at + 2);
        at = end < 0 ? text.length : end + 2;
      } else return;
    }
  };
  const string = (): string => {
    const start = at;
    let end = at + 1;
    while (end < text.length && text[end] !== '"') {
      if (text[end] === "\\") end += 1;
      if (text[end] === "\n") fail("unterminated", start);
      end += 1;
    }
    if (end >= text.length) fail("unterminated", start);
    at = end + 1;
    try {
      return JSON.parse(text.slice(start, at)) as string;
    } catch {
      return fail("badString", start);
    }
  };
  const value = (): unknown => {
    skip();
    const ch = text[at];
    if (ch === "{") {
      at += 1;
      const out: Record<string, unknown> = {};
      skip();
      if (text[at] === "}") {
        at += 1;
        return out;
      }
      for (;;) {
        skip();
        if (text[at] === "}") {
          at += 1;
          return out;
        }
        if (text[at] !== '"') fail(text[at] === undefined ? "unexpectedEnd" : "expectedKey");
        const key = string();
        skip();
        if (text[at] !== ":") fail("expectedColon");
        at += 1;
        out[key] = value();
        skip();
        if (text[at] === ",") {
          at += 1;
          continue;
        }
        if (text[at] === "}") {
          at += 1;
          return out;
        }
        fail(text[at] === undefined ? "unexpectedEnd" : text[at] === '"' ? "missingComma" : "expectedBrace");
      }
    }
    if (ch === "[") {
      at += 1;
      const out: unknown[] = [];
      for (;;) {
        skip();
        if (text[at] === "]") {
          at += 1;
          return out;
        }
        out.push(value());
        skip();
        if (text[at] === ",") {
          at += 1;
          continue;
        }
        if (text[at] === "]") {
          at += 1;
          return out;
        }
        fail(text[at] === undefined ? "unexpectedEnd" : "missingComma");
      }
    }
    if (ch === '"') return string();
    const literal = /^(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(at));
    if (literal) {
      at += literal[0].length;
      return JSON.parse(literal[0]);
    }
    return fail(ch === undefined ? "unexpectedEnd" : "unexpected");
  };
  const result = value();
  skip();
  if (at < text.length) fail("trailing");
  return result;
}

// ---------------------------------------------------------------------------------------------
// Specs ⇄ JSON
// ---------------------------------------------------------------------------------------------

/** The transport a URL most likely speaks: `/sse` at the end is the 2024-11-05 one. */
export function transportOfUrl(url: string): "http" | "sse" {
  try {
    return new URL(url.trim()).pathname.replace(/\/+$/, "").endsWith("/sse") ? "sse" : "http";
  } catch {
    return /\/sse\/?$/.test(url.trim()) ? "sse" : "http";
  }
}

function pairsOf(value: unknown, isHeader = false): McpPair[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>).map(([key, raw]) => {
    const text = typeof raw === "string" ? raw : JSON.stringify(raw);
    return { key, value: text, secret: text === REDACTED || isSecretName(key) || (isHeader && /^authorization$/i.test(key)) };
  });
}

/** Headers as the form's authentication choice: one `Authorization: Bearer …` is a token. */
export function authOf(headers: McpPair[]): Pick<McpSpec, "auth" | "token" | "headers"> {
  if (headers.length === 0) return { auth: "none", token: "", headers: [] };
  if (headers.length === 1 && /^authorization$/i.test(headers[0].key)) {
    const value = headers[0].value;
    if (value === REDACTED) return { auth: "token", token: REDACTED, headers: [] };
    const bearer = /^Bearer\s+(.+)$/i.exec(value);
    if (bearer) return { auth: "token", token: bearer[1], headers: [] };
  }
  return { auth: "headers", token: "", headers };
}

/** The headers a spec sends, from its authentication choice. */
export function headersOf(spec: McpSpec): McpPair[] {
  if (spec.auth === "token") {
    const token = spec.token.trim();
    if (!token) return [];
    return [{ key: "Authorization", value: token === REDACTED ? REDACTED : `Bearer ${token}`, secret: true }];
  }
  if (spec.auth === "headers") return spec.headers.filter((pair) => pair.key.trim());
  return [];
}

/** One server's JSON entry — Claude's `.mcp.json` shape — as a spec named `name`. */
export function specFromJson(name: string, raw: unknown): McpSpec | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  const url = [entry.url, entry.serverUrl, entry.httpUrl].find((u) => typeof u === "string") as string | undefined;
  const type = typeof entry.type === "string" ? entry.type.toLowerCase() : typeof entry.transport === "string" ? (entry.transport as string).toLowerCase() : "";
  if (url) {
    const transport: McpTransport = type === "sse" ? "sse" : type ? "http" : transportOfUrl(url);
    return { ...EMPTY_SPEC, name, transport, url, ...authOf(pairsOf(entry.headers, true)) };
  }
  if (typeof entry.command !== "string") return null;
  const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
  // A command written with its arguments in one string (`"command": "npx -y pkg"`).
  const words = args.length === 0 ? splitCommandLine(entry.command) : [entry.command, ...args];
  return {
    ...EMPTY_SPEC,
    name,
    transport: "stdio",
    commandLine: joinCommandLine(words[0] ?? "", words.slice(1)),
    env: pairsOf(entry.env),
  };
}

/** The servers a JSON document declares, in every wrapping READMEs use. */
export function specsFromJson(text: string): McpSpec[] {
  let parsed: unknown;
  try {
    parsed = parseLenientJson(text);
  } catch (error) {
    // `"name": { … }` copied without the braces around it.
    if (/^\s*"/.test(text)) {
      try {
        parsed = parseLenientJson(`{${text}}`);
      } catch {
        throw error;
      }
    } else throw error;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new JsonError("notObject", 1, 1);
  const root = parsed as Record<string, unknown>;
  const holder = [root.mcpServers, root.servers, (root.mcp as Record<string, unknown> | undefined)?.servers, root.context_servers].find(
    (h) => h && typeof h === "object" && !Array.isArray(h),
  ) as Record<string, unknown> | undefined;
  if (holder) {
    return Object.entries(holder)
      .map(([name, entry]) => specFromJson(name, entry))
      .filter((spec): spec is McpSpec => spec !== null);
  }
  // A single entry with no name around it.
  const single = specFromJson(typeof root.name === "string" ? root.name : "", root);
  if (single) return [single];
  // `{ "name": { "command": … } }`.
  const named = Object.entries(root)
    .map(([name, entry]) => specFromJson(name, entry))
    .filter((spec): spec is McpSpec => spec !== null);
  if (named.length > 0) return named;
  throw new JsonError("noServer", 1, 1);
}

function objectOf(pairs: McpPair[]): Record<string, string> {
  return Object.fromEntries(pairs.filter((pair) => pair.key.trim()).map((pair) => [pair.key.trim(), pair.value]));
}

/** One spec as its JSON entry. */
export function specToJsonEntry(spec: McpSpec): Record<string, unknown> {
  if (spec.transport === "stdio") {
    const [command = "", ...args] = splitCommandLine(spec.commandLine);
    const entry: Record<string, unknown> = { command, args };
    if (spec.env.some((pair) => pair.key.trim())) entry.env = objectOf(spec.env);
    return entry;
  }
  const entry: Record<string, unknown> = { type: spec.transport, url: spec.url.trim() };
  const headers = headersOf(spec);
  if (headers.length > 0) entry.headers = objectOf(headers);
  return entry;
}

/** Specs as a `{ "mcpServers": … }` document, pretty-printed. */
export function specsToJson(specs: McpSpec[]): string {
  const servers: Record<string, unknown> = {};
  for (const spec of specs) servers[spec.name.trim() || "servidor"] = specToJsonEntry(spec);
  return JSON.stringify({ mcpServers: servers }, null, 2);
}

// ---------------------------------------------------------------------------------------------
// Whatever was pasted
// ---------------------------------------------------------------------------------------------

export type PastedSource = "json" | "claude" | "env" | "url" | "command";

export interface Pasted {
  source: PastedSource;
  specs: McpSpec[];
  /** `env`: variables only, to merge into the form as it is. */
  env?: McpPair[];
}

/** `claude mcp add [options] <name> [-- command args… | url]`. */
function fromClaudeAdd(words: string[]): McpSpec | null {
  const rest = words.slice(3);
  let transport: McpTransport | null = null;
  const env: McpPair[] = [];
  const headers: McpPair[] = [];
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const word = rest[i];
    if (word === "--") {
      positional.push(...rest.slice(i + 1));
      break;
    }
    const takes = (flag: string, short?: string) => word === flag || (short !== undefined && word === short);
    const inline = (flag: string) => (word.startsWith(`${flag}=`) ? word.slice(flag.length + 1) : null);
    if (takes("--transport", "-t") || inline("--transport") !== null) {
      const value = inline("--transport") ?? rest[++i] ?? "";
      transport = value === "sse" ? "sse" : value === "stdio" ? "stdio" : "http";
    } else if (takes("--env", "-e") || inline("--env") !== null) {
      env.push(...parsePairs(inline("--env") ?? rest[++i] ?? ""));
    } else if (takes("--header", "-H") || inline("--header") !== null) {
      headers.push(...parsePairs(inline("--header") ?? rest[++i] ?? "", "header"));
    } else if (takes("--scope", "-s") || inline("--scope") !== null) {
      if (inline("--scope") === null) i += 1;
    } else if (word.startsWith("-") && positional.length === 0) {
      // An option this reader does not know, without a value it can be sure of.
    } else {
      positional.push(word);
    }
  }
  const [name = "", ...target] = positional;
  if (target.length === 0) return null;
  if (/^https?:\/\//.test(target[0]) && transport !== "stdio") {
    return { ...EMPTY_SPEC, name, transport: transport ?? transportOfUrl(target[0]), url: target[0], ...authOf(headers) };
  }
  return { ...EMPTY_SPEC, name, transport: "stdio", commandLine: joinCommandLine(target[0], target.slice(1)), env };
}

/** Reads a paste into specs, or `null` when it is none of the shapes above. */
export function readPasted(text: string): Pasted | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (/^[{["]/.test(trimmed)) {
    try {
      const specs = specsFromJson(trimmed);
      if (specs.length > 0) return { source: "json", specs };
    } catch {
      // Maybe a lone object of variables.
      const env = parsePairs(trimmed);
      if (env.length > 0) return { source: "env", specs: [], env };
      return null;
    }
  }
  const words = splitCommandLine(trimmed.replace(/\\\r?\n/g, " "));
  if (words[0] === "claude" && words[1] === "mcp" && words[2] === "add") {
    const spec = fromClaudeAdd(words);
    return spec ? { source: "claude", specs: [spec] } : null;
  }
  if (/^https?:\/\/\S+$/.test(trimmed)) {
    return { source: "url", specs: [{ ...EMPTY_SPEC, transport: transportOfUrl(trimmed), url: trimmed }] };
  }
  const lines = trimmed.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith("#"));
  if (lines.length > 0 && lines.every((line) => PAIR_LINE.test(line))) {
    return { source: "env", specs: [], env: parsePairs(trimmed) };
  }
  if (lines.length === 1) {
    return { source: "command", specs: [{ ...EMPTY_SPEC, commandLine: joinCommandLine(words[0] ?? "", words.slice(1)) }] };
  }
  return null;
}

/** Keeps the secret marks a person set on pairs that are still there, by name. */
export function keepSecretMarks(next: McpPair[], previous: McpPair[]): McpPair[] {
  return next.map((pair) => {
    const before = previous.find((p) => p.key === pair.key);
    return before ? { ...pair, secret: pair.value === REDACTED ? true : before.secret } : pair;
  });
}
