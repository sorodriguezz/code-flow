import { TOOLS } from "./toolbox/catalog";
import { SETTINGS_SECTIONS } from "./settingsCatalog";

/**
 * The app's own `:` commands — typed in an assistant chat's box or in the command palette, with the
 * next word suggested at every step.
 *
 *   :notes                          Notes, here
 *   :notes isle                     Notes in an island (a window of its own)
 *   :notes isle TRANSPORTE          …on workspace TRANSPORTE
 *   :notes open Reunión de equipo   a note, opened
 *   :notes isle TRANSPORTE open X   both: the island, on that workspace, on that note
 *   :notes back                     the island comes back to the main window
 *   :repo api isle                  a repository of any workspace, in its own window
 *   :repo api changes               …on one of its tabs
 *   :settings keybindings chat      a settings section, on one of its tabs
 *   :ws TRANSPORTE                  this window to another workspace
 *
 * An app's grammar is `:<app> [isle] [WORKSPACE] [<verb> [argument]]`: the words before the verb
 * are where (an island, a workspace), the verb is what, and its argument is which — an item of the
 * app found by name, a free text, or one of a fixed set of words.
 *
 * **The words are English and never translated** (user, 2026-12-15; `CommandMenu`'s reason): a
 * command that changed with the interface language would be a different command in each one. What
 * a suggestion *says* beside it follows the language; that is the caller's.
 *
 * Pure — no stores — so the grammar and the suggestions can be tested on their own. The items an
 * argument names come in through `AppCmdContext.items`; `appCommandRun` provides them and carries
 * the commands out, and `appVerbs` is what each verb does.
 */

// ── The catalogue ──────────────────────────────────────────────────────────────────────────────

/** What follows a verb. */
export type VerbArg =
  /** One of the app's things, by name — a note, a request, a host. `list` names the list. */
  | { kind: "item"; list: string; optional?: true }
  /** Free words — a title, a search. */
  | { kind: "text"; optional?: true }
  /** One of a fixed set of words. */
  | { kind: "choice"; choices: readonly string[]; optional?: true };

export interface VerbSpec {
  name: string;
  aliases?: readonly string[];
  arg?: VerbArg;
  /**
   * Done without bringing the app on screen — running a flow, locking the vault, opening a team's
   * floating chat. Carried out in the window that holds the app all the same.
   */
  quiet?: true;
}

export interface AppTarget {
  /** What is typed after the colon. */
  name: string;
  /** The rail key it opens (`railApps.appKey`). */
  appKey: string;
  /** Other English words that find it. */
  aliases?: readonly string[];
  /** Not scoped to a workspace (`WorkspaceApp.global`): no workspace is suggested for it. */
  global?: true;
  verbs: readonly VerbSpec[];
}

/** Every app can be brought back from its island. */
const BACK: VerbSpec = { name: "back", aliases: ["return", "dock"], quiet: true };

const item = (list: string, optional?: true): VerbArg => ({ kind: "item", list, ...(optional ? { optional } : {}) });
const text = (optional?: true): VerbArg => ({ kind: "text", ...(optional ? { optional } : {}) });
const choice = (choices: readonly string[], optional?: true): VerbArg => ({ kind: "choice", choices, ...(optional ? { optional } : {}) });
const OPEN = ["view", "watch", "show"] as const;

export const API_PROTOCOL_WORDS = ["http", "graphql", "websocket", "socketio", "grpc", "mqtt"] as const;
export const VAULT_KIND_WORDS = ["login", "card", "note", "identity", "key", "database", "server", "storage", "file"] as const;
/** `drawio` is what the mxgraph format is called where people meet it. */
export const DIAGRAM_FORMAT_WORDS = ["drawio", "dbml", "excalidraw", "mermaid", "archify"] as const;
export const ENGINE_SECTIONS = ["overview", "containers", "images", "volumes", "networks", "compose", "build", "market", "envs", "sandboxes"] as const;
export const KUBE_SECTIONS = ["overview", "topology", "helm", "pods", "deployments", "statefulsets", "daemonsets", "jobs", "cronjobs", "services", "ingresses", "configmaps", "secrets", "persistentvolumeclaims", "events", "nodes", "namespaces"] as const;
export const AZURE_SECTIONS = ["resources", "topology", "health", "activity", "query"] as const;
/** A repository's tabs, as `:repo api <view>` names them. */
export const REPO_VIEW_WORDS = ["graph", "changes", "editor", "reviewer", "codemap", "env", "pipelines", "term"] as const;

/** Every app of the rail, by the word it is typed with, and what each can be told. Kept in step
 *  with `APPS` by a test; `appVerbs` carries each verb out. */
export const APP_TARGETS: readonly AppTarget[] = [
  {
    name: "client",
    appKey: "api:requests",
    aliases: ["api", "http", "requests"],
    verbs: [
      { name: "open", aliases: OPEN, arg: item("requests") },
      { name: "new", arg: choice(API_PROTOCOL_WORDS, true) },
      { name: "collection", arg: item("collections") },
      { name: "run", arg: item("collections") },
      { name: "env", arg: item("environments") },
      { name: "envs" },
      { name: "collections" },
      { name: "history" },
      { name: "import" },
      { name: "cookies" },
      { name: "send" },
      { name: "save" },
      BACK,
    ],
  },
  {
    name: "db",
    appKey: "api:database",
    aliases: ["database", "databases", "sql"],
    verbs: [
      { name: "open", aliases: OPEN, arg: item("connections") },
      { name: "query", arg: item("consoles") },
      { name: "console", arg: item("connections", true) },
      { name: "connect", arg: item("connections"), quiet: true },
      { name: "disconnect", arg: item("connections"), quiet: true },
      { name: "new" },
      { name: "find" },
      { name: "explorer" },
      { name: "history" },
      { name: "files" },
      { name: "messaging", aliases: ["mq", "brokers"] },
      BACK,
    ],
  },
  {
    name: "agents",
    appKey: "agents",
    aliases: ["crew"],
    verbs: [
      { name: "board" },
      { name: "teams" },
      { name: "roster" },
      { name: "inboxes" },
      { name: "live" },
      { name: "routines" },
      { name: "workshop" },
      { name: "team", arg: item("teams") },
      { name: "chat", arg: item("teams"), quiet: true },
      { name: "call", arg: item("teams"), quiet: true },
      { name: "agent", arg: item("agents"), quiet: true },
      { name: "launch", arg: text(true) },
      { name: "new-team", arg: text(true) },
      { name: "new-agent" },
      BACK,
    ],
  },
  {
    name: "specs",
    appKey: "stories",
    aliases: ["stories", "requirements"],
    verbs: [
      { name: "batches" },
      { name: "review" },
      { name: "wiki" },
      { name: "open", aliases: OPEN, arg: item("batches") },
      { name: "page", arg: item("pages") },
      { name: "new-page", arg: text(true) },
      BACK,
    ],
  },
  {
    name: "remote",
    appKey: "remote",
    aliases: ["ssh", "hosts"],
    verbs: [
      { name: "open", aliases: OPEN, arg: item("hosts") },
      { name: "shell", aliases: ["terminal"], arg: item("hosts") },
      { name: "sftp", aliases: ["files"], arg: item("hosts") },
      { name: "screen", aliases: ["vnc"], arg: item("hosts") },
      { name: "details", arg: item("hosts") },
      { name: "forwards" },
      { name: "log" },
      { name: "new", arg: text(true) },
      BACK,
    ],
  },
  {
    name: "notes",
    appKey: "notes",
    aliases: ["note", "meetings"],
    verbs: [
      { name: "open", aliases: OPEN, arg: item("notes") },
      { name: "new", arg: text(true) },
      { name: "daily", aliases: ["today"] },
      { name: "meeting", arg: text(true) },
      { name: "book", arg: item("books") },
      { name: "search", arg: text() },
      { name: "graph" },
      { name: "grid" },
      { name: "list" },
      { name: "trash" },
      { name: "share", arg: item("notes"), quiet: true },
      { name: "import" },
      BACK,
    ],
  },
  {
    name: "diagram",
    appKey: "diagrams",
    aliases: ["diagrams", "schemas"],
    verbs: [
      { name: "open", aliases: OPEN, arg: item("diagrams") },
      { name: "new", arg: choice(DIAGRAM_FORMAT_WORDS, true) },
      { name: "search", arg: text() },
      { name: "import" },
      { name: "grid" },
      { name: "list" },
      { name: "ai" },
      BACK,
    ],
  },
  {
    name: "arch",
    appKey: "architecture",
    aliases: ["architecture"],
    verbs: [
      { name: "open", aliases: OPEN, arg: item("arch") },
      { name: "new", arg: text(true) },
      { name: "diagram" },
      { name: "review" },
      { name: "simulate" },
      { name: "decisions" },
      { name: "ask" },
      BACK,
    ],
  },
  {
    name: "ui",
    appKey: "design",
    aliases: ["design", "ux"],
    verbs: [
      { name: "open", aliases: OPEN, arg: item("designs") },
      { name: "new", arg: text(true) },
      { name: "prototype", aliases: ["play"], arg: item("designs", true) },
      { name: "flow" },
      { name: "canvas" },
      BACK,
    ],
  },
  {
    name: "keys",
    appKey: "vault",
    aliases: ["vault", "passwords", "secrets"],
    global: true,
    verbs: [
      { name: "unlock" },
      { name: "lock", quiet: true },
      { name: "open", aliases: OPEN, arg: item("vault") },
      { name: "new", arg: choice(VAULT_KIND_WORDS, true) },
      { name: "search", arg: text() },
      { name: "generate", aliases: ["password"], quiet: true },
      { name: "import" },
      { name: "export" },
      BACK,
    ],
  },
  {
    name: "chat",
    appKey: "chat",
    aliases: ["chats"],
    global: true,
    verbs: [{ name: "open", aliases: OPEN, arg: item("conversations") }, { name: "new" }, BACK],
  },
  {
    name: "flows",
    appKey: "flows",
    aliases: ["flow", "automations"],
    verbs: [
      { name: "open", aliases: OPEN, arg: item("flows") },
      { name: "run", arg: item("flows"), quiet: true },
      { name: "enable", arg: item("flows"), quiet: true },
      { name: "disable", arg: item("flows"), quiet: true },
      { name: "new" },
      { name: "editor" },
      { name: "executions", aliases: ["runs"] },
      { name: "tests" },
      { name: "schedule" },
      { name: "tables" },
      { name: "failures" },
      BACK,
    ],
  },
  {
    name: "container",
    appKey: "containers",
    aliases: ["containers", "docker-app", "k8s-app"],
    global: true,
    verbs: [
      { name: "docker", arg: choice(ENGINE_SECTIONS, true) },
      { name: "podman", arg: choice(ENGINE_SECTIONS, true) },
      { name: "kubernetes", aliases: ["k8s", "kube"], arg: choice(KUBE_SECTIONS, true) },
      { name: "azure", arg: choice(AZURE_SECTIONS, true) },
      { name: "start", arg: item("containers"), quiet: true },
      { name: "stop", arg: item("containers"), quiet: true },
      { name: "restart", arg: item("containers"), quiet: true },
      { name: "logs", arg: item("containers") },
      BACK,
    ],
  },
  {
    name: "tools",
    appKey: "toolbox",
    aliases: ["toolbox"],
    global: true,
    // Every tool by its own id — `:tools jwt`, `:tools uuid`.
    verbs: [{ name: "home" }, ...TOOLS.map((tool) => ({ name: tool.id })), BACK],
  },
];

/** The commands that are not an app of the rail. */
export const REPO_WORD = "repo";
export const WS_WORD = "ws";
export const SETTINGS_WORD = "settings";
export const TERM_WORD = "term";
/** The bottom dock's «Servicios» panel — the same as `:term services`, by its own name. */
export const SERVICES_WORD = "services";
const REPO_ALIASES = ["repository", "project"];
const WS_ALIASES = ["workspace"];
const SETTINGS_ALIASES = ["prefs", "config", "preferences"];
const TERM_ALIASES = ["terminal"];
const SERVICES_ALIASES = ["service"];
/** `:term` and what it is told. */
export const TERM_VERBS = ["new", "services", "max", "hide"] as const;
/** Settings sections by the word they are typed with — their ids, plus the name people use. */
const SETTINGS_ALIAS: Record<string, string> = { shortcuts: "keybindings", keys: "keybindings", ai: "claude", models: "claude" };

/** The word for "in a window of its own". `isle` is the one suggested. */
export const ISLE_WORD = "isle";
const ISLE_WORDS = new Set([ISLE_WORD, "island"]);

// ── Types ──────────────────────────────────────────────────────────────────────────────────────

export interface CmdWorkspace {
  id: string;
  name: string;
}

export interface CmdProject {
  id: string;
  name: string;
  workspaceId: string;
}

/** One thing a verb can name: a note, a request, a host. */
export interface CmdItem {
  id: string;
  name: string;
  /** Said beside it — a note's book, a request's method. */
  detail?: string;
}

export interface AppCmdContext {
  workspaces: readonly CmdWorkspace[];
  /** Every workspace's repositories — the ones whose lists are loaded. */
  projects: readonly CmdProject[];
  activeWorkspaceId: string | null;
  /**
   * The items of `list` in `workspaceId` (`null`: this window's). `null` while not known — not read
   * yet, or not readable from here (a locked vault): the name typed is then passed on as it is,
   * and the window that holds the app finds it.
   */
  items?: (list: string, workspaceId: string | null) => readonly CmdItem[] | null;
}

export type AppCmd =
  | {
      kind: "app";
      appKey: string;
      isle: boolean;
      /** `null`: the window's own. */
      workspaceId: string | null;
      verb?: string;
      /** The argument as typed. */
      arg?: string;
      /** The item it named, when the name was found here. */
      itemId?: string;
      quiet?: boolean;
    }
  | { kind: "repo"; projectId: string; workspaceId: string; isle: boolean; view?: string; back?: boolean }
  | { kind: "ws"; workspaceId: string }
  | { kind: "settings"; section: string; tab?: string }
  | { kind: "term"; verb?: string };

export type AppCmdTarget =
  | { kind: "app"; app: AppTarget }
  | { kind: "repo" }
  | { kind: "ws" }
  | { kind: "settings" }
  | { kind: "term" }
  | { kind: "services" };

export interface AppCmdSuggestion {
  /** The command as it reads: `:notes isle TRANSPORTE`. */
  text: string;
  /** What Tab puts in the box: the command and a space, to go on typing. */
  complete: string;
  /** What Enter runs — `null` for words that need more after them (`:repo`, `:notes open`). */
  command: AppCmd | null;
  target: AppCmdTarget;
  /** The part this row adds — what the caller describes beside it. */
  adds: "target" | "here" | "isle" | "workspace" | "verb" | "item" | "choice" | "text" | "repo" | "view" | "section" | "tab";
  workspace?: CmdWorkspace;
  project?: CmdProject;
  verb?: VerbSpec;
  item?: CmdItem;
}

// ── Words ──────────────────────────────────────────────────────────────────────────────────────

/** Case and accents ignored — "transporte" finds «TRANSPORTE», "reunion" finds «Reunión». */
export function foldWord(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

const words = (text: string) => foldWord(text).split(/\s+/).filter(Boolean);
const isIsle = (word: string) => ISLE_WORDS.has(foldWord(word));
const named = (word: string, name: string, aliases: readonly string[] = []) => {
  const w = foldWord(word);
  return w === name || aliases.includes(w);
};

/** The target a typed word names exactly, by its name or an alias. */
export function targetOf(word: string): AppCmdTarget | null {
  const w = foldWord(word);
  if (!w) return null;
  if (named(w, REPO_WORD, REPO_ALIASES)) return { kind: "repo" };
  if (named(w, WS_WORD, WS_ALIASES)) return { kind: "ws" };
  if (named(w, SETTINGS_WORD, SETTINGS_ALIASES)) return { kind: "settings" };
  if (named(w, TERM_WORD, TERM_ALIASES)) return { kind: "term" };
  if (named(w, SERVICES_WORD, SERVICES_ALIASES)) return { kind: "services" };
  const app = APP_TARGETS.find((a) => named(w, a.name, a.aliases));
  return app ? { kind: "app", app } : null;
}

/** The target word of a `:` draft, when its first word names one — what decides whether the rest is
 *  read as this grammar or left to the palette's search. */
export function appCommandTarget(text: string): AppCmdTarget | null {
  const body = text.trimStart();
  if (!body.startsWith(":")) return null;
  return targetOf(body.slice(1).split(/\s/)[0] ?? "");
}

export function verbOf(app: AppTarget, word: string): VerbSpec | null {
  return app.verbs.find((v) => named(word, v.name, v.aliases)) ?? null;
}

/** The one of `list` a typed name means: exact first, then the only one it starts, then the only
 *  one it is in. `null` when none or several. */
export function resolveByName<T extends { name: string }>(query: string, list: readonly T[]): T | null {
  const q = foldWord(query.trim());
  if (!q) return null;
  const exact = list.filter((x) => foldWord(x.name) === q);
  if (exact.length >= 1) return exact.length === 1 ? exact[0] : null;
  const starts = list.filter((x) => foldWord(x.name).startsWith(q));
  if (starts.length === 1) return starts[0];
  const within = list.filter((x) => foldWord(x.name).includes(q));
  return within.length === 1 ? within[0] : null;
}

export function resolveWorkspace(query: string, workspaces: readonly CmdWorkspace[]): CmdWorkspace | null {
  return resolveByName(query, workspaces);
}

/** Every word typed starts one of the row's words — `isle tr` finds `isle TRANSPORTE`. */
function matches(typed: string[], rowWords: string[]): boolean {
  return typed.every((tok) => rowWords.some((w) => w.startsWith(tok)));
}

/** Workspaces in the order suggestions list them: this window's first, then the switcher's. */
function workspacesInOrder(ctx: AppCmdContext): CmdWorkspace[] {
  const here = ctx.workspaces.filter((w) => w.id === ctx.activeWorkspaceId);
  return [...here, ...ctx.workspaces.filter((w) => w.id !== ctx.activeWorkspaceId)];
}

/** A draft cut in words: the colon's first word, the words typed in full after it, and the one
 *  being typed (empty when the text ends in a space). */
function split(text: string): { head: string; done: string[]; partial: string } | null {
  const body = text.trimStart();
  if (!body.startsWith(":")) return null;
  const tokens = body.slice(1).split(/\s+/);
  const endsOpen = /\s$/.test(body);
  const head = tokens.shift() ?? "";
  const rest = tokens.filter(Boolean);
  const partial = endsOpen ? "" : (rest.pop() ?? "");
  return { head, done: rest, partial };
}

// ── An app's words ─────────────────────────────────────────────────────────────────────────────

interface AppWords {
  isle: boolean;
  /** The words before the verb that are not `isle`: the workspace's name. */
  wsWords: string[];
  verb: VerbSpec | null;
  /** The words after the verb, a trailing `isle` taken off. */
  argWords: string[];
}

function readAppWords(app: AppTarget, tokens: readonly string[]): AppWords {
  let isle = false;
  const wsWords: string[] = [];
  let verb: VerbSpec | null = null;
  let at = 0;
  for (; at < tokens.length; at++) {
    const tok = tokens[at];
    if (isIsle(tok)) {
      isle = true;
      continue;
    }
    const v = verbOf(app, tok);
    if (v) {
      verb = v;
      at += 1;
      break;
    }
    wsWords.push(tok);
  }
  const argWords = verb ? tokens.slice(at) : [];
  if (argWords.length > 0 && isIsle(argWords[argWords.length - 1])) {
    argWords.pop();
    isle = true;
  }
  return { isle, wsWords, verb, argWords };
}

/** What the argument of `verb` resolves to, or `undefined` when it does not fit. */
function readArg(verb: VerbSpec, argText: string, ctx: AppCmdContext, workspaceId: string | null): { arg?: string; itemId?: string } | undefined {
  const value = argText.trim();
  const spec = verb.arg;
  if (!spec) return value ? undefined : {};
  if (!value) return spec.optional ? {} : undefined;
  if (spec.kind === "text") return { arg: value };
  if (spec.kind === "choice") {
    const hit = spec.choices.find((c) => c === foldWord(value));
    return hit ? { arg: hit } : undefined;
  }
  const list = ctx.items?.(spec.list, workspaceId) ?? null;
  if (!list) return { arg: value };
  const found = resolveByName(value, list);
  return found ? { arg: found.name, itemId: found.id } : undefined;
}

// ── Parsing ────────────────────────────────────────────────────────────────────────────────────

/**
 * What a whole draft runs, or `null` — not a command, or one whose workspace, repository, verb or
 * item does not resolve to exactly one. Enter with a `null` here takes the first suggestion instead.
 */
export function parseAppCommand(text: string, ctx: AppCmdContext): AppCmd | null {
  const target = appCommandTarget(text);
  if (!target) return null;
  const tokens = text.trim().replace(/^:/, "").split(/\s+/).slice(1).filter(Boolean);

  if (target.kind === "app") {
    const { isle, wsWords, verb, argWords } = readAppWords(target.app, tokens);
    let workspaceId: string | null = null;
    if (wsWords.length > 0) {
      if (target.app.global) return null;
      const ws = resolveWorkspace(wsWords.join(" "), ctx.workspaces);
      if (!ws) return null;
      workspaceId = ws.id;
    }
    const base = { kind: "app" as const, appKey: target.app.appKey, isle, workspaceId };
    if (!verb) return base;
    const arg = readArg(verb, argWords.join(" "), ctx, workspaceId);
    if (!arg) return null;
    return { ...base, verb: verb.name, ...arg, ...(verb.quiet ? { quiet: true } : {}) };
  }

  if (target.kind === "ws") {
    if (tokens.some(isIsle)) return null;
    const ws = resolveWorkspace(tokens.join(" "), ctx.workspaces);
    return ws ? { kind: "ws", workspaceId: ws.id } : null;
  }

  if (target.kind === "settings") {
    if (tokens.length === 0) return { kind: "settings", section: "general" };
    const section = settingsSection(tokens[0]);
    if (!section || tokens.length > 2) return null;
    if (tokens.length === 1) return { kind: "settings", section: section.id };
    const tab = section.tabs?.find((t) => t.id === foldWord(tokens[1]));
    return tab ? { kind: "settings", section: section.id, tab: tab.id } : null;
  }

  // Runs as `:term services`: one panel, two ways to name it.
  if (target.kind === "services") return tokens.length === 0 ? { kind: "term", verb: "services" } : null;

  if (target.kind === "term") {
    if (tokens.length === 0) return { kind: "term" };
    const verb = TERM_VERBS.find((v) => v === foldWord(tokens[0]));
    return verb && tokens.length === 1 ? { kind: "term", verb } : null;
  }

  // `:repo <name> [isle] [WS] [view|back]`
  let rest = tokens.filter((tok) => !isIsle(tok));
  const isle = rest.length !== tokens.length;
  let view: string | undefined;
  let back = false;
  const last = rest.length > 1 ? foldWord(rest[rest.length - 1]) : "";
  if ((REPO_VIEW_WORDS as readonly string[]).includes(last)) {
    view = last;
    rest = rest.slice(0, -1);
  } else if (last === "back") {
    back = true;
    rest = rest.slice(0, -1);
  }
  if (rest.length === 0) return null;
  let hits = repoOf(rest, ctx);
  const query = hits[0]?.workspaceQuery ?? "";
  if (query) {
    const ws = resolveWorkspace(query, ctx.workspaces);
    hits = ws ? hits.filter((h) => h.project.workspaceId === ws.id && h.workspaceQuery === query) : [];
  } else if (hits.length > 1) {
    // Two workspaces with an `api`: the one this window is on, when it has one.
    const here = hits.filter((h) => h.project.workspaceId === ctx.activeWorkspaceId);
    hits = here.length === 1 ? here : hits;
  }
  if (hits.length !== 1) return null;
  const { project } = hits[0];
  return { kind: "repo", projectId: project.id, workspaceId: project.workspaceId, isle, ...(view ? { view } : {}), ...(back ? { back } : {}) };
}

function settingsSection(word: string) {
  const w = foldWord(word);
  const id = SETTINGS_ALIAS[w] ?? w;
  return SETTINGS_SECTIONS.find((s) => s.id === id) ?? null;
}

/** The repository the words after `:repo` name, and what is left after its name (a workspace). A
 *  name with spaces in it is matched whole — the longest name that the words start with. */
function repoOf(rest: string[], ctx: AppCmdContext): { project: CmdProject; workspaceQuery: string }[] {
  const typed = foldWord(rest.join(" "));
  const found: { project: CmdProject; workspaceQuery: string }[] = [];
  for (const project of ctx.projects) {
    const name = foldWord(project.name);
    if (typed === name) found.push({ project, workspaceQuery: "" });
    else if (typed.startsWith(`${name} `)) found.push({ project, workspaceQuery: typed.slice(name.length + 1) });
  }
  const longest = Math.max(0, ...found.map((f) => f.project.name.length));
  return found.filter((f) => f.project.name.length === longest);
}

// ── Suggestions ────────────────────────────────────────────────────────────────────────────────

/**
 * What the box suggests for a `:` draft, best first — always the next word: while the first word is
 * typed, the targets it starts; after an app, its verbs, `isle` and the workspaces; after a verb,
 * the items it can name or the words it takes. A row that is exactly what was typed goes first, so
 * Enter on a finished command runs that command.
 */
export function suggestAppCommands(text: string, ctx: AppCmdContext, limit = 40): AppCmdSuggestion[] {
  const parts = split(text);
  if (!parts) return [];
  const body = text.trimStart();
  if (!/\s/.test(body.slice(1))) return targetRows(foldWord(parts.head)).slice(0, limit);
  const target = targetOf(parts.head);
  if (!target) return [];

  let rows: AppCmdSuggestion[];
  if (target.kind === "app") rows = appRows(target.app, parts.done, parts.partial, ctx);
  else if (target.kind === "ws") rows = wsRows([...parts.done, parts.partial], ctx);
  else if (target.kind === "settings") rows = settingsRows(parts.done, parts.partial);
  else if (target.kind === "term") rows = termRows(parts.done, parts.partial);
  else if (target.kind === "services") rows = [];
  else rows = repoRows(parts.done, parts.partial, ctx);

  const exact = foldWord(body.trim().replace(/\s+/g, " "));
  const first = rows.findIndex((s) => foldWord(s.text) === exact);
  if (first > 0) rows.unshift(...rows.splice(first, 1));
  return rows.slice(0, limit);
}

function appRows(app: AppTarget, done: string[], partial: string, ctx: AppCmdContext): AppCmdSuggestion[] {
  const target: AppCmdTarget = { kind: "app", app };
  const said = readAppWords(app, done);
  const rows: AppCmdSuggestion[] = [];
  const p = foldWord(partial);

  if (!said.verb) {
    // Where: the workspace the words so far name — once they name exactly one.
    const wsTyped = said.wsWords.join(" ");
    const ws = wsTyped ? resolveWorkspace(wsTyped, ctx.workspaces) : null;
    if (wsTyped && !ws) {
      // Half a workspace name, in more than one word: only workspaces until it is one.
      return workspaceRows(app, said.isle, [...said.wsWords.map(foldWord), ...(p ? [p] : [])], ctx);
    }
    const prefix = `:${app.name}${said.isle ? ` ${ISLE_WORD}` : ""}${ws ? ` ${ws.name}` : ""}`;
    const base: AppCmd = { kind: "app", appKey: app.appKey, isle: said.isle, workspaceId: ws?.id ?? null };
    if (!p) rows.push({ text: prefix, complete: `${prefix} `, command: base, target, adds: said.isle ? "isle" : ws ? "workspace" : "here", workspace: ws ?? undefined });
    for (const verb of app.verbs) {
      if (p && !verb.name.startsWith(p) && !verb.aliases?.some((a) => a.startsWith(p))) continue;
      const vText = `${prefix} ${verb.name}`;
      const runs = !verb.arg || verb.arg.optional;
      rows.push({
        text: vText,
        complete: `${vText} `,
        command: runs ? { ...base, verb: verb.name, ...(verb.quiet ? { quiet: true } : {}) } : null,
        target,
        adds: "verb",
        verb,
        workspace: ws ?? undefined,
      });
    }
    if (!said.isle && ISLE_WORD.startsWith(p)) {
      const iText = `:${app.name} ${ISLE_WORD}${ws ? ` ${ws.name}` : ""}`;
      rows.push({ text: iText, complete: `${iText} `, command: { ...base, isle: true }, target, adds: "isle", workspace: ws ?? undefined });
    }
    if (!ws && !app.global) rows.push(...workspaceRows(app, said.isle, p ? [p] : [], ctx));
    return rows;
  }

  // A verb: what it takes.
  const verb = said.verb;
  const wsTyped = said.wsWords.join(" ");
  const ws = wsTyped ? resolveWorkspace(wsTyped, ctx.workspaces) : null;
  if (wsTyped && !ws) return [];
  const head = `:${app.name}${said.isle ? ` ${ISLE_WORD}` : ""}${ws ? ` ${ws.name}` : ""} ${verb.name}`;
  const base: AppCmd = { kind: "app", appKey: app.appKey, isle: said.isle, workspaceId: ws?.id ?? null, verb: verb.name, ...(verb.quiet ? { quiet: true } : {}) };
  const typedArg = [...said.argWords, ...(partial ? [partial] : [])].join(" ");
  const spec = verb.arg;
  const isleRow = (t: string, command: AppCmd): AppCmdSuggestion | null =>
    said.isle || verb.quiet ? null : { text: `${t} ${ISLE_WORD}`, complete: `${t} ${ISLE_WORD}`, command: { ...command, isle: true } as AppCmd, target, adds: "isle", verb, workspace: ws ?? undefined };

  if (!spec) {
    rows.push({ text: head, complete: head, command: base, target, adds: "verb", verb, workspace: ws ?? undefined });
    const extra = isleRow(head, base);
    if (extra && ISLE_WORD.startsWith(foldWord(partial))) rows.push(extra);
    return rows;
  }
  if (spec.optional && !typedArg) rows.push({ text: head, complete: `${head} `, command: base, target, adds: "verb", verb, workspace: ws ?? undefined });

  if (spec.kind === "choice") {
    const q = foldWord(typedArg);
    for (const c of spec.choices) {
      if (q && !c.startsWith(q)) continue;
      const t = `${head} ${c}`;
      rows.push({ text: t, complete: t, command: { ...base, arg: c }, target, adds: "choice", verb, workspace: ws ?? undefined });
    }
    return rows;
  }
  if (spec.kind === "text") {
    if (typedArg.trim()) rows.push({ text: `${head} ${typedArg}`, complete: `${head} ${typedArg}`, command: { ...base, arg: typedArg.trim() }, target, adds: "text", verb, workspace: ws ?? undefined });
    return rows;
  }
  // An item: the app's things whose names hold every word typed.
  const list = ctx.items?.(spec.list, ws?.id ?? null) ?? null;
  const q = words(typedArg);
  if (list) {
    const hits = list.filter((it) => q.every((w) => foldWord(it.name).includes(w)));
    // Those it starts first: «Reu» puts «Reunión…» before «Preparar reunión».
    hits.sort((a, b) => Number(!foldWord(b.name).startsWith(q[0] ?? "")) - Number(!foldWord(a.name).startsWith(q[0] ?? "")));
    for (const it of hits.slice(0, 40)) {
      const t = `${head} ${it.name}`;
      const command: AppCmd = { ...base, arg: it.name, itemId: it.id };
      rows.push({ text: t, complete: `${t} `, command, target, adds: "item", verb, item: it, workspace: ws ?? undefined });
    }
    // The item typed in full: its island next.
    const whole = hits.find((it) => foldWord(it.name) === foldWord(typedArg.trim()));
    if (whole && !partial) {
      const extra = isleRow(`${head} ${whole.name}`, { ...base, arg: whole.name, itemId: whole.id });
      if (extra) rows.push(extra);
    }
  } else if (typedArg.trim()) {
    // Not known here (a locked vault, a list still being read): the name goes as typed.
    rows.push({ text: `${head} ${typedArg}`, complete: `${head} ${typedArg}`, command: { ...base, arg: typedArg.trim() }, target, adds: "text", verb, workspace: ws ?? undefined });
  }
  return rows;
}

function workspaceRows(app: AppTarget, isle: boolean, typed: string[], ctx: AppCmdContext): AppCmdSuggestion[] {
  const target: AppCmdTarget = { kind: "app", app };
  const rows: AppCmdSuggestion[] = [];
  for (const ws of workspacesInOrder(ctx)) {
    if (!matches(typed, words(ws.name))) continue;
    const t = `:${app.name}${isle ? ` ${ISLE_WORD}` : ""} ${ws.name}`;
    rows.push({ text: t, complete: `${t} `, command: { kind: "app", appKey: app.appKey, isle, workspaceId: ws.id }, target, adds: "workspace", workspace: ws });
  }
  return rows;
}

function wsRows(typed: string[], ctx: AppCmdContext): AppCmdSuggestion[] {
  const q = typed.map(foldWord).filter(Boolean);
  return workspacesInOrder(ctx)
    .filter((ws) => matches(q, words(ws.name)))
    .map((ws) => {
      const t = `:${WS_WORD} ${ws.name}`;
      return { text: t, complete: t, command: { kind: "ws", workspaceId: ws.id }, target: { kind: "ws" }, adds: "workspace", workspace: ws } satisfies AppCmdSuggestion;
    });
}

function settingsRows(done: string[], partial: string): AppCmdSuggestion[] {
  const target: AppCmdTarget = { kind: "settings" };
  const p = foldWord(partial);
  if (done.length === 0) {
    const rows: AppCmdSuggestion[] = [];
    for (const section of SETTINGS_SECTIONS) {
      const aliases = Object.entries(SETTINGS_ALIAS).filter(([, id]) => id === section.id).map(([alias]) => alias);
      if (p && !section.id.startsWith(p) && !aliases.some((a) => a.startsWith(p))) continue;
      const t = `:${SETTINGS_WORD} ${section.id}`;
      rows.push({ text: t, complete: section.tabs?.length ? `${t} ` : t, command: { kind: "settings", section: section.id }, target, adds: "section" });
    }
    return rows;
  }
  const section = settingsSection(done[0]);
  if (!section || done.length > 1) return [];
  return (section.tabs ?? [])
    .filter((tab) => !p || tab.id.startsWith(p))
    .map((tab) => {
      const t = `:${SETTINGS_WORD} ${section.id} ${tab.id}`;
      return { text: t, complete: t, command: { kind: "settings", section: section.id, tab: tab.id }, target, adds: "tab" } satisfies AppCmdSuggestion;
    });
}

function termRows(done: string[], partial: string): AppCmdSuggestion[] {
  if (done.length > 0) return [];
  const p = foldWord(partial);
  const target: AppCmdTarget = { kind: "term" };
  const rows: AppCmdSuggestion[] = p ? [] : [{ text: `:${TERM_WORD}`, complete: `:${TERM_WORD} `, command: { kind: "term" }, target, adds: "here" }];
  for (const verb of TERM_VERBS) {
    if (p && !verb.startsWith(p)) continue;
    const t = `:${TERM_WORD} ${verb}`;
    rows.push({ text: t, complete: t, command: { kind: "term", verb }, target, adds: "verb" });
  }
  return rows;
}

function repoRows(done: string[], partial: string, ctx: AppCmdContext): AppCmdSuggestion[] {
  const target: AppCmdTarget = { kind: "repo" };
  const typed = [...done, ...(partial ? [partial] : [])].map(foldWord);
  const rows: AppCmdSuggestion[] = [];

  // A repository named in full: its tabs, its island, its way back — the next word.
  const named = done.length > 0 ? parseAppCommand(`:${REPO_WORD} ${done.join(" ")}`, ctx) : null;
  if (named?.kind === "repo" && !named.view && !named.back) {
    const project = ctx.projects.find((p) => p.id === named.projectId);
    const ws = ctx.workspaces.find((w) => w.id === named.workspaceId);
    const prefix = `:${REPO_WORD} ${done.join(" ")}`;
    const p = foldWord(partial);
    for (const view of [...REPO_VIEW_WORDS, ...(named.isle ? [] : [ISLE_WORD]), "back"]) {
      if (p && !view.startsWith(p)) continue;
      const t = `${prefix} ${view}`;
      const command: AppCmd = view === ISLE_WORD ? { ...named, isle: true } : view === "back" ? { ...named, back: true } : { ...named, view };
      rows.push({ text: t, complete: t, command, target, adds: view === ISLE_WORD ? "isle" : "view", project, workspace: ws });
    }
    if (rows.length > 0) return rows;
  }

  const order = workspacesInOrder(ctx);
  const rank = (id: string) => {
    const at = order.findIndex((w) => w.id === id);
    return at === -1 ? order.length : at;
  };
  const projects = [...ctx.projects].sort((a, b) => rank(a.workspaceId) - rank(b.workspaceId));
  const shared = (p: CmdProject) => ctx.projects.filter((o) => foldWord(o.name) === foldWord(p.name)).length > 1;
  for (const project of projects) {
    const ws = ctx.workspaces.find((w) => w.id === project.workspaceId);
    if (!ws) continue;
    // The workspace is said only when two of them hold a repository of that name — otherwise the
    // name alone is the whole command, and the row says where it lives beside it.
    const where = shared(project) ? ` ${ws.name}` : "";
    for (const isle of [false, true]) {
      const t = `:${REPO_WORD} ${project.name}${isle ? ` ${ISLE_WORD}` : ""}${where}`;
      if (!matches(typed, [...words(project.name), ...(isle ? [ISLE_WORD] : []), ...words(ws.name)])) continue;
      rows.push({ text: t, complete: `${t} `, command: { kind: "repo", projectId: project.id, workspaceId: ws.id, isle }, target, adds: "repo", workspace: ws, project });
    }
  }
  return rows;
}

/** The first word being typed: the targets it starts — by their name first, then by an alias
 *  (`:re` lists `:remote` and `:repo` before `:client`, found by `requests`). */
function targetRows(typed: string): AppCmdSuggestion[] {
  const all: { s: AppCmdSuggestion; name: string; aliases: readonly string[] }[] = [
    ...APP_TARGETS.map((app) => ({
      s: { text: `:${app.name}`, complete: `:${app.name} `, command: { kind: "app", appKey: app.appKey, isle: false, workspaceId: null }, target: { kind: "app", app }, adds: "target" } as AppCmdSuggestion,
      name: app.name,
      aliases: app.aliases ?? [],
    })),
    { s: { text: `:${REPO_WORD}`, complete: `:${REPO_WORD} `, command: null, target: { kind: "repo" }, adds: "target" }, name: REPO_WORD, aliases: REPO_ALIASES },
    { s: { text: `:${WS_WORD}`, complete: `:${WS_WORD} `, command: null, target: { kind: "ws" }, adds: "target" }, name: WS_WORD, aliases: WS_ALIASES },
    { s: { text: `:${SETTINGS_WORD}`, complete: `:${SETTINGS_WORD} `, command: { kind: "settings", section: "general" }, target: { kind: "settings" }, adds: "target" }, name: SETTINGS_WORD, aliases: SETTINGS_ALIASES },
    { s: { text: `:${TERM_WORD}`, complete: `:${TERM_WORD} `, command: { kind: "term" }, target: { kind: "term" }, adds: "target" }, name: TERM_WORD, aliases: TERM_ALIASES },
    {
      s: { text: `:${SERVICES_WORD}`, complete: `:${SERVICES_WORD}`, command: { kind: "term", verb: "services" }, target: { kind: "services" }, adds: "target" },
      name: SERVICES_WORD,
      aliases: SERVICES_ALIASES,
    },
  ];
  const byName = all.filter((row) => row.name.startsWith(typed));
  const byAlias = all.filter((row) => !row.name.startsWith(typed) && row.aliases.some((alias) => alias.startsWith(typed)));
  const rows = [...byName, ...byAlias].map((row) => row.s);
  // The word typed exactly, first: `:db` before `:diagram`.
  const at = rows.findIndex((r) => r.text === `:${typed}`);
  if (at > 0) rows.unshift(...rows.splice(at, 1));
  return rows;
}
