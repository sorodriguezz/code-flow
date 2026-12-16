/**
 * What the first character of a message in the assistant's chats (a repository's, a workspace's)
 * asks for, besides `/` (commands, `CommandMenu`) and `@` (mentions, `MentionMenu`):
 *
 * - `!cmd` runs `cmd` in the repository and attaches its output to the next question.
 * - `&cmd` starts `cmd` in a terminal of its own and leaves it running (a dev server, a watcher).
 * - `+postit|note|task|prompt text` keeps something without asking the model anything.
 * - `?question` asks on the side, in the quick-ask box, outside this conversation.
 * - `:notes isle TRANSPORTE`, `:repo api` run the app's own commands (`lib/appCommands`), and
 *   anything else after `:` searches the command palette's rows.
 *
 * Every word typed after a prefix is English and stays English whatever the interface language —
 * the user's rule (2026-12-15), and `CommandMenu`'s reason for it.
 * - `#482`, `#AB-1931`, `#a3f9c2e` anywhere in a message name a PR, a work item or a commit.
 *
 * `>` is deliberately not one of them: «Responder esto» puts the quoted passage in the box as a
 * Markdown quote, which starts with `>`.
 *
 * Pure, so the parsing can be tested without a DOM.
 */

export interface PrefixRepo {
  id: string;
  name: string;
  path: string;
}

export type CaptureKind = "postit" | "note" | "task" | "prompt";

export type PrefixIntent =
  | { kind: "shell"; command: string; repoId: string | null }
  | { kind: "background"; command: string; repoId: string | null }
  | { kind: "capture"; what: CaptureKind; text: string }
  | { kind: "ask"; text: string }
  | { kind: "action"; query: string };

/** The words `+` takes — English only, like every command word. */
const CAPTURE_WORDS: Record<string, CaptureKind> = {
  postit: "postit",
  "post-it": "postit",
  note: "note",
  task: "task",
  todo: "task",
  prompt: "prompt",
};

export const CAPTURE_KINDS: readonly CaptureKind[] = ["postit", "note", "task", "prompt"];

/** The word a capture is typed with. */
export const CAPTURE_WORD: Record<CaptureKind, string> = { postit: "postit", note: "note", task: "task", prompt: "prompt" };

/**
 * A command's repository, when its first word names one: `!api pnpm test` in a workspace chat runs
 * `pnpm test` in `api`. Only with more than one repository to choose from — in a repository chat
 * `!api` is a command called `api`.
 */
export function splitRepo(rest: string, repos: readonly PrefixRepo[]): { repoId: string | null; command: string } {
  const text = rest.trim();
  if (repos.length < 2) return { repoId: null, command: text };
  const cut = text.search(/\s/);
  if (cut === -1) return { repoId: null, command: text };
  const word = text.slice(0, cut).toLowerCase();
  const repo = repos.find((r) => r.name.toLowerCase() === word || baseName(r.path).toLowerCase() === word);
  return repo ? { repoId: repo.id, command: text.slice(cut).trim() } : { repoId: null, command: text };
}

function baseName(path: string): string {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? path;
}

/**
 * The intent of a whole draft, or `null` for an ordinary message. A prefix with nothing after it is
 * not an intent yet (the box is being written), and neither is a second line under a `!`: a pasted
 * script runs as one only from a code block's ▶.
 */
export function parsePrefix(draft: string, repos: readonly PrefixRepo[]): PrefixIntent | null {
  const text = draft.trim();
  if (text.length < 2) return null;
  const head = text[0];
  const rest = text.slice(1);
  if (head === "!" || head === "&") {
    // `![alt](url)` is a Markdown image, not a command.
    if (!rest.trim() || (head === "!" && rest.startsWith("["))) return null;
    const { repoId, command } = splitRepo(rest, repos);
    if (!command) return null;
    return { kind: head === "!" ? "shell" : "background", command, repoId };
  }
  if (head === "+") {
    const cut = rest.search(/\s/);
    const word = (cut === -1 ? rest : rest.slice(0, cut)).toLowerCase();
    const what = CAPTURE_WORDS[word];
    // `+1`, `+ otra cosa`: a message, not a capture.
    if (!what) return null;
    return { kind: "capture", what, text: cut === -1 ? "" : rest.slice(cut).trim() };
  }
  if (head === "?") {
    // `?` alone, and `??` (a question that starts with question marks), are messages.
    if (rest.startsWith("?") || !rest.trim()) return null;
    return { kind: "ask", text: rest.trim() };
  }
  if (head === ":") {
    // `:)` and `: algo` are messages; an action is a word right after the colon.
    if (!/^[\p{L}\p{N}]/u.test(rest)) return null;
    return { kind: "action", query: rest.trim() };
  }
  return null;
}

/** Which prefix a draft is being written with, as soon as its first character is typed — what
 *  the box's look and its menus follow. */
export function prefixOf(draft: string): "!" | "&" | "+" | "?" | ":" | null {
  const head = draft.trimStart()[0];
  if (head === "!" && draft.trimStart()[1] === "[") return null;
  if (head === "!" || head === "&" || head === "+" || head === ":") return head;
  if (head === "?" && !draft.trimStart().startsWith("??")) return "?";
  return null;
}

// ── References: `#…` ─────────────────────────────────────────────────────────────────────────

export type RefKind = "pr" | "workItem" | "commit" | "run";

export interface ChatRef {
  token: string;
  kind: RefKind;
}

/**
 * The `#` references in a message. Not a Markdown heading (`# Título`, a `#` followed by a space),
 * and not a colour (`#fff`, `#00ff00`): a commit is seven hex characters or more with a digit and a
 * letter in it.
 */
export function findRefs(text: string): ChatRef[] {
  const found: ChatRef[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/(^|[\s(,;])#([A-Za-z][A-Za-z0-9]*-\d+|ci-\d+|run-\d+|\d+|[0-9a-f]{7,40})(?![\w-])/g)) {
    const token = m[2];
    let kind: RefKind;
    if (/^\d+$/.test(token)) kind = "pr";
    else if (/^(ci|run)-\d+$/i.test(token)) kind = "run";
    else if (/^[0-9a-f]{7,40}$/.test(token)) {
      if (!/\d/.test(token) || !/[a-f]/.test(token)) continue;
      kind = "commit";
    } else kind = "workItem";
    if (seen.has(token)) continue;
    seen.add(token);
    found.push({ token, kind });
  }
  return found;
}

const REF_WORDS: Record<RefKind, string> = {
  pr: "el pull request",
  workItem: "el work item o historia",
  commit: "el commit",
  run: "la corrida de pipeline",
};

/**
 * What a message with references carries for the model: what each one is, and to look them up
 * with CodeFlow's own tools rather than guess. Put after the user's words, never in place of them.
 */
export function refsNote(refs: readonly ChatRef[], repos: readonly string[]): string {
  if (refs.length === 0) return "";
  const where = repos.length === 1 ? ` del repositorio ${repos[0]}` : repos.length > 1 ? ` de este workspace (${repos.join(", ")})` : "";
  const lines = refs.map((ref) => `- #${ref.token}: ${REF_WORDS[ref.kind]}${ref.kind === "run" ? ` ${ref.token.replace(/^\D+-/, "")}` : ""}`);
  return `\n\n---\nReferencias${where} (léelas con tus herramientas de CodeFlow — descripción, comentarios, checks o el log que falló — antes de responder):\n${lines.join("\n")}`;
}

// ── /goal ────────────────────────────────────────────────────────────────────────────────────

/** The objective is kept in the chat's pinned instructions, after this line, so every turn carries
 *  it (`context::pinned`) and the instructions the user pinned stay theirs. */
export const GOAL_MARK = "[Objetivo de la conversación]";

export interface ChatGoal {
  text: string;
  /** A command that must end with code 0 for the goal to be met — `/goal !pnpm test`. */
  check: string | null;
}

/** `/goal`'s argument: its words, and the condition when they are a `!command`. */
export function parseGoal(args: string): ChatGoal | null {
  const text = args.trim();
  if (!text) return null;
  if (text.startsWith("!")) {
    const check = text.slice(1).trim();
    return check ? { text: `Que \`${check}\` termine sin errores`, check } : null;
  }
  const inline = text.match(/(?:^|\s)!(\S.*)$/);
  return inline ? { text: text.slice(0, inline.index).trim() || `Que \`${inline[1].trim()}\` termine sin errores`, check: inline[1].trim() } : { text, check: null };
}

/** The goal in pinned instructions, if any. */
export function goalOf(instructions: string): ChatGoal | null {
  const at = instructions.indexOf(GOAL_MARK);
  if (at === -1) return null;
  const body = instructions.slice(at + GOAL_MARK.length).trim();
  const check = body.match(/\nCondición: `([^`]+)`/);
  const text = body
    .replace(/\nCondición: `[^`]+`[\s\S]*$/, "")
    .replace(/\nTrabaja hacia este objetivo en cada turno\.\s*$/, "")
    .trim();
  return text ? { text, check: check ? check[1] : null } : null;
}

/** `instructions` with the goal set (or taken out, with `null`). */
export function withGoal(instructions: string, goal: ChatGoal | null): string {
  const at = instructions.indexOf(GOAL_MARK);
  const own = (at === -1 ? instructions : instructions.slice(0, at)).trim();
  if (!goal) return own;
  const condition = goal.check
    ? `\nCondición: \`${goal.check}\` termina con código 0. Al final de cada turno CodeFlow la comprueba y, si no se cumple, te manda la salida para que sigas.`
    : "";
  const block = `${GOAL_MARK}\n${goal.text}${condition}\nTrabaja hacia este objetivo en cada turno.`;
  return own ? `${own}\n\n${block}` : block;
}

// ── Output for the model ─────────────────────────────────────────────────────────────────────

/** A file name for a command's output: `salida-pnpm-test.txt`. */
export function outputFileName(command: string, prefix = "salida"): string {
  const slug = command
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return `${prefix}-${slug || "comando"}.txt`;
}

/** How long a run took, said the way the chat says it: `850 ms`, `4,2 s`, `3 min 5 s`. */
export function formatMillis(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1).replace(".", ",")} s`;
  const minutes = Math.floor(ms / 60_000);
  return `${minutes} min ${Math.round((ms % 60_000) / 1000)} s`;
}

/** The file attached for a run: the command, where and how it ended, then its output. */
export function outputDocument(run: { command: string; repo: string; code: number | null; millis: number; stopped: boolean; output: string }): string {
  const ended = run.stopped ? "detenido" : run.code === null ? "terminó por una señal" : `código ${run.code}`;
  return `$ ${run.command}\n# en ${run.repo} · ${ended} · ${formatMillis(run.millis)}\n\n${run.output.trimEnd() || "(sin salida)"}\n`;
}

/** Whether an attachment is a command's output (`outputFileName`) — drawn as a run, not a file. */
export function isOutputFile(name: string): boolean {
  return /^(salida|objetivo)-[a-z0-9-]*\.txt$/.test(name);
}

export interface ParsedRun {
  command: string;
  repo: string;
  /** `ok` (code 0), `failed` (another code), `stopped`, `signal`. */
  status: "ok" | "failed" | "stopped" | "signal";
  code: number | null;
  time: string;
  output: string;
}

/** [`outputDocument`] read back — `null` for a file that is not one. */
export function parseOutputDocument(text: string): ParsedRun | null {
  const match = text.match(/^\$ (.*)\n# en (.*) · (detenido|terminó por una señal|código (-?\d+)) · (.*)\n\n([\s\S]*)$/);
  if (!match) return null;
  const [, command, repo, ended, code, time, body] = match;
  const status = ended === "detenido" ? "stopped" : code === undefined ? "signal" : code === "0" ? "ok" : "failed";
  const output = body.trimEnd();
  return { command, repo, status, code: code === undefined ? null : Number(code), time, output: output === "(sin salida)" ? "" : output };
}

// ── /run, /test ──────────────────────────────────────────────────────────────────────────────

export interface RepoScript {
  /** What is run: `pnpm run build`, `make test`. */
  command: string;
  /** Its name in the file: `build`. */
  name: string;
  /** Where it came from: `package.json`, `Makefile`. */
  source: string;
  /** The script's own text, when it has one — what the row says under the name. */
  detail?: string;
}

/** The package manager a repository's lockfile says it uses. */
export function packageManager(files: readonly string[]): "pnpm" | "yarn" | "bun" | "npm" {
  if (files.includes("pnpm-lock.yaml")) return "pnpm";
  if (files.includes("yarn.lock")) return "yarn";
  if (files.includes("bun.lockb") || files.includes("bun.lock")) return "bun";
  return "npm";
}

/** The scripts of a `package.json`, as `<manager> run <name>`. Unreadable JSON is none. */
export function packageScripts(json: string, manager: string): RepoScript[] {
  try {
    const scripts = (JSON.parse(json) as { scripts?: Record<string, unknown> }).scripts ?? {};
    return Object.entries(scripts)
      .filter(([, body]) => typeof body === "string")
      .map(([name, body]) => ({ command: `${manager} run ${name}`, name, source: "package.json", detail: String(body) }));
  } catch {
    return [];
  }
}

/** A Makefile's targets — the plain ones, not patterns, variables or `.PHONY`. */
export function makeTargets(text: string): RepoScript[] {
  const names = new Set<string>();
  for (const m of text.matchAll(/^([A-Za-z0-9][A-Za-z0-9_.-]*)\s*:(?!=)/gm)) names.add(m[1]);
  return [...names].map((name) => ({ command: `make ${name}`, name, source: "Makefile" }));
}

/**
 * The command that runs a repository's tests, from its scripts and the files at its root — `null`
 * when nothing says how.
 */
export function testCommand(scripts: readonly RepoScript[], files: readonly string[]): string | null {
  const named = scripts.find((s) => s.source === "package.json" && s.name === "test") ?? scripts.find((s) => s.name === "test");
  if (named) return named.command;
  if (files.includes("Cargo.toml")) return "cargo test";
  if (files.includes("go.mod")) return "go test ./...";
  if (files.includes("gradlew")) return "./gradlew test";
  if (files.includes("pom.xml")) return "mvn -q test";
  if (files.includes("pyproject.toml") || files.includes("pytest.ini") || files.includes("setup.py")) return "python -m pytest -q";
  if (files.some((f) => f.endsWith(".sln") || f.endsWith(".csproj"))) return "dotnet test";
  return null;
}

/**
 * What of a test run the model needs: the lines that say what failed, and the summary at the end.
 * A passing run is its last lines.
 */
export function testFailures(output: string, code: number | null): string {
  const lines = output.split("\n");
  if (code === 0) return lines.slice(-15).join("\n");
  const marks = /(FAIL|✕|✗|×|Error|error|failed|FAILED|panicked|AssertionError|Expected|Received|assert)/;
  const keep = new Set<number>();
  lines.forEach((line, i) => {
    if (!marks.test(line)) return;
    for (let at = Math.max(0, i - 2); at <= Math.min(lines.length - 1, i + 8); at++) keep.add(at);
  });
  for (let at = Math.max(0, lines.length - 20); at < lines.length; at++) keep.add(at);
  const out: string[] = [];
  let last = -2;
  for (const at of [...keep].sort((a, b) => a - b)) {
    if (at !== last + 1 && out.length > 0) out.push("…");
    out.push(lines[at]);
    last = at;
  }
  return out.join("\n");
}
