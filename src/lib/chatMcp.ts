/**
 * `/mcp` in the assistant's two chats — the grammar, kept pure so it can be tested:
 *
 * - `/mcp` lists the MCP servers this conversation can use, each with whether it is on.
 * - `/mcp jira ¿qué tickets tengo abiertos?` asks the model, telling it to answer with that server's
 *   tools; the server is switched on for the conversation first when it was off.
 * - `/mcp jira search_issues query="login" limit=5` runs one tool of a server declared in CodeFlow
 *   directly — no model in between — and attaches what it answered to the next message.
 *
 * The CLIs have a `/mcp` of their own (Claude Code's and Codex's are interactive and never offered
 * here); in these chats the app's is the one that runs, and what it sends the model never starts
 * with `/`, so no CLI takes it for a command of its own.
 */

/** What `/mcp` was given: the server's name and what follows it. */
export function splitMcpArgs(args: string): { server: string; rest: string } {
  const text = args.trim();
  const cut = text.search(/\s/);
  if (cut === -1) return { server: text, rest: "" };
  return { server: text.slice(0, cut), rest: text.slice(cut).trim() };
}

/** The tool a direct call names, when the first word after the server is one of its tools. */
export function directTool(rest: string, tools: readonly string[]): { tool: string; args: string } | null {
  const { server: word, rest: args } = splitMcpArgs(rest);
  if (!word) return null;
  const tool = tools.find((name) => name === word) ?? tools.find((name) => name.toLowerCase() === word.toLowerCase());
  return tool ? { tool, args } : null;
}

/** A value as typed: JSON when it reads as JSON (`5`, `true`, `"a b"`, `[1,2]`, `{"a":1}`), else
 *  the text itself. */
function valueOf(raw: string): unknown {
  if (raw === "") return "";
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/**
 * A direct call's arguments: a JSON object as it is, or `key=value` pairs — quoted values may hold
 * spaces (`query="broken login"`), and a value that reads as JSON is taken as JSON (`limit=5`,
 * `open=true`, `labels=["bug"]`). A bare word with no `=` is an error: the tool would not know
 * which argument it is.
 */
export function parseToolArgs(text: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const source = text.trim();
  if (!source) return { ok: true, value: {} };
  if (source.startsWith("{")) {
    try {
      const value: unknown = JSON.parse(source);
      if (value && typeof value === "object" && !Array.isArray(value)) return { ok: true, value: value as Record<string, unknown> };
      return { ok: false, error: source };
    } catch {
      return { ok: false, error: source };
    }
  }
  const value: Record<string, unknown> = {};
  let i = 0;
  while (i < source.length) {
    while (i < source.length && /\s/.test(source[i])) i++;
    if (i >= source.length) break;
    const eq = source.indexOf("=", i);
    const space = source.slice(i).search(/\s/);
    if (eq === -1 || (space !== -1 && i + space < eq)) {
      const word = source.slice(i, space === -1 ? undefined : i + space);
      return { ok: false, error: word };
    }
    const key = source.slice(i, eq);
    i = eq + 1;
    let raw = "";
    const open = source[i];
    if (open === '"' || open === "'") {
      let j = i + 1;
      while (j < source.length && source[j] !== open) j += source[j] === "\\" ? 2 : 1;
      raw = source.slice(i + 1, j).replace(/\\(.)/g, "$1");
      i = j + 1;
      value[key] = raw;
      continue;
    }
    if (open === "[" || open === "{") {
      // A JSON array or object: up to its matching bracket.
      const close = open === "[" ? "]" : "}";
      let depth = 0;
      let j = i;
      let quoted = false;
      for (; j < source.length; j++) {
        const c = source[j];
        if (quoted) {
          if (c === "\\") j++;
          else if (c === '"') quoted = false;
        } else if (c === '"') quoted = true;
        else if (c === open) depth++;
        else if (c === close && --depth === 0) break;
      }
      raw = source.slice(i, j + 1);
      i = j + 1;
    } else {
      const end = source.slice(i).search(/\s/);
      raw = end === -1 ? source.slice(i) : source.slice(i, i + end);
      i = end === -1 ? source.length : i + end;
    }
    value[key] = valueOf(raw);
  }
  return { ok: true, value };
}

/** The required arguments of a tool written as `key=` for the user to fill in. */
export function argTemplate(params: readonly { name: string; required: boolean }[]): string {
  return params
    .filter((p) => p.required)
    .map((p) => `${p.name}=`)
    .join(" ");
}

/** A file name for a direct call's answer. */
export function callFileName(server: string, tool: string): string {
  const safe = (s: string) => s.replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "") || "mcp";
  return `mcp-${safe(server)}-${safe(tool)}.txt`;
}
