import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MutableRefObject } from "react";
import { Bookmark, FileCode2, FolderGit2, GitPullRequest, ListTodo, MessageCircleQuestion, NotebookPen, Plug, ScrollText, StickyNote, Workflow, Wrench } from "lucide-react";
import type { ComposerOps } from "./PanelComposer";
import type { PickerModel, PickerRow } from "../chat/ComposerPicker";
import { COMMANDS_WITH_ARGS, type ComposerCommand } from "../chat/CommandMenu";
import {
  CAPTURE_KINDS,
  CAPTURE_WORD,
  findRefs,
  formatMillis,
  goalOf,
  makeTargets,
  outputDocument,
  outputFileName,
  packageManager,
  packageScripts,
  parseGoal,
  parsePrefix,
  prefixOf,
  refsNote,
  testCommand,
  testFailures,
  withGoal,
  type CaptureKind,
  type ChatGoal,
  type PrefixRepo,
  type RepoScript,
} from "../../lib/chatPrefixes";
import { buildPaletteItems, filterPaletteItems, paletteSourcesNow } from "../../lib/paletteItems";
import { appCommandTarget, parseAppCommand, suggestAppCommands } from "../../lib/appCommands";
import { onItemsRead } from "../../lib/appCommandItems";
import { appCommandContextNow, appSuggestionDetail, appSuggestionIcon, ensureAllProjectLists, runAppCommand } from "../../lib/appCommandRun";
import { listDir, readFileText } from "../../lib/tauri/commands";
import { serviceLog } from "../../lib/tauri/services";
import { quickAskAsk } from "../../lib/tauri/chatShell";
import { chatMcpServers, chatMcpSet, type McpServerView } from "../../lib/tauri/chatCommands";
import { mcpCall, mcpTools, type McpProbe } from "../../lib/tauri/mcpCommands";
import { argTemplate, callFileName, directTool, parseToolArgs, splitMcpArgs } from "../../lib/chatMcp";
import { MAX_SAVED_PROMPTS, suggestPromptName } from "../../lib/savedPrompts";
import { PROMPT_ERROR } from "../chat/PromptsButton";
import type { NoteTemplate } from "../../types/notes";
import { useChatPinsStore, NO_PINS } from "../../state/chatPinsStore";
import { useChatShellStore } from "../../state/chatShellStore";
import { btwContext, useChatBtwStore } from "../../state/chatBtwStore";
import { useCiStore } from "../../state/ciStore";
import { useT } from "../../state/languageStore";
import { useNotesStore } from "../../state/notesStore";
import { usePostitsStore } from "../../state/postitsStore";
import { usePrStore } from "../../state/prStore";
import { useProblemsStore } from "../../state/problemsStore";
import { useSavedPromptsStore } from "../../state/savedPromptsStore";
import { isActive, useServicesStore } from "../../state/servicesStore";
import { readTerminalText, useTerminalStore } from "../../state/terminalStore";
import { pushErrorToast, useToastStore } from "../../state/toastStore";
import { useWorkspaceStore } from "../../state/workspaceStore";

/** `/goal !cmd`: how many turns the chat goes on by itself before it stops and says so. */
const GOAL_MAX_ROUNDS = 5;
/** `/term`: what is kept of a terminal — its last lines. */
const TERM_LINES = 200;
/** `/logs`: what is kept of a service's log. */
const LOG_LINES = 300;

interface Args {
  tabKey: string;
  conversationId: string;
  workspaceId: string | null;
  /** Where `!` and the repository commands can run: the repository chat's one, the workspace's all. */
  repos: readonly PrefixRepo[];
  draft: string;
  setDraft: (text: string) => void;
  caret: number;
  sending: boolean;
  cancelling: boolean;
  ops: MutableRefObject<ComposerOps>;
  onSent: () => void;
  /** The last answer, for `+note` with nothing after it. */
  lastAnswer: string | null;
  /** The conversation, as context for `/btw`. */
  messages: readonly { role: string; content: string }[];
  /** The conversation's engine and model — what answers a `/btw`. */
  provider: string;
  model: string;
  /** Whose MCP switches `/mcp` reads and sets — the same scope as the composer's MCP menu. */
  mcpScope?: { accountId?: string | null; workspaceId?: string | null; projectId?: string | null; conversationId?: string | null };
  /** Switches held for a conversation that does not exist yet. */
  mcpHeld?: { switches: Record<string, boolean>; onSet: (server: string, enabled: boolean) => void };
}

/** `/mcp`: the tools of each server declared in CodeFlow, read once a session (starting a server
 *  is not free) — and again after a failure. */
const mcpToolsCache = new Map<string, Promise<McpProbe>>();
function toolsOf(workspaceId: string, name: string): Promise<McpProbe> {
  const key = `${workspaceId}:${name.toLowerCase()}`;
  let found = mcpToolsCache.get(key);
  if (!found) {
    found = mcpTools(workspaceId, name);
    mcpToolsCache.set(key, found);
    void found.then((probe) => !probe.ok && mcpToolsCache.delete(key)).catch(() => mcpToolsCache.delete(key));
  }
  return found;
}

const toast = (text: string, tone: "success" | "info" = "info") => useToastStore.getState().pushToast(text, tone);

/**
 * Everything the assistant's two chats do with a message's first character and with their own
 * commands — see `lib/chatPrefixes` for the grammar and `CommandMenu` for the commands. The composer
 * asks this before it sends anything: `submit` answers whether it took the text.
 */
export function useChatPrefixes(args: Args) {
  const { tabKey, conversationId, workspaceId, repos, draft, setDraft, caret, sending, cancelling } = args;
  const t = useT();
  const live = useRef(args);
  live.current = args;

  // ── Where commands run ─────────────────────────────────────────────────────────────────────
  const targetId = useChatShellStore((s) => s.target[tabKey] ?? null);
  const editorProjectId = useWorkspaceStore((s) => s.activeProjectId);
  const repo = useMemo<PrefixRepo | null>(() => {
    if (repos.length === 0) return null;
    return repos.find((r) => r.id === targetId) ?? repos.find((r) => r.id === editorProjectId) ?? repos[0];
  }, [repos, targetId, editorProjectId]);
  const repoRef = useRef(repo);
  repoRef.current = repo;
  const chooseRepo = (id: string) => useChatShellStore.getState().setTarget(tabKey, id);

  const prefix = prefixOf(draft);

  // ── Running and attaching ──────────────────────────────────────────────────────────────────
  const attachText = async (name: string, text: string) => {
    const file = await live.current.ops.current.attachBytes(name, new TextEncoder().encode(text));
    if (!file) pushErrorToast(t("chat.cmd.attachFailed"));
    return file;
  };

  /** Runs `command` in `where`, then attaches what it printed — and sends, when `send`. */
  const runAndAttach = async (
    command: string,
    where: PrefixRepo,
    opts: { label?: string; file?: string; send?: string | null; shape?: (output: string, code: number | null) => string; emptyIsNothing?: string },
  ) => {
    try {
      const result = await useChatShellStore.getState().run(tabKey, { label: opts.label ?? command, command, repoName: where.name, repoPath: where.path });
      const output = opts.shape ? opts.shape(result.output, result.code) : result.output;
      if (opts.emptyIsNothing && !output.trim() && result.code === 0) {
        toast(opts.emptyIsNothing);
        return null;
      }
      const doc = outputDocument({ command, repo: where.name, code: result.code, millis: result.millis, stopped: result.stopped, output });
      const file = await attachText(opts.file ?? outputFileName(command), doc);
      if (file && opts.send !== undefined && opts.send !== null) {
        live.current.ops.current.send(opts.send, null);
        live.current.onSent();
      } else if (file) {
        const ended = result.stopped ? t("chat.cmd.stopped") : t("chat.cmd.exitCode", { code: result.code ?? "—" });
        toast(t("chat.cmd.attached", { command: opts.label ?? command, ended, time: formatMillis(result.millis) }));
      }
      return result;
    } catch (e) {
      pushErrorToast(String(e));
      return null;
    }
  };

  const needRepo = (): PrefixRepo | null => {
    const where = repoRef.current;
    if (!where) pushErrorToast(t("chat.runCodeNoRepo"));
    return where;
  };

  // ── Repository scripts (`/run`, `/test`) ───────────────────────────────────────────────────
  const scriptsCache = useRef(new Map<string, Promise<{ scripts: RepoScript[]; files: string[] }>>());
  const loadScripts = (where: PrefixRepo) => {
    let found = scriptsCache.current.get(where.path);
    if (!found) {
      found = (async () => {
        const files = (await listDir(where.path).catch(() => [])).map((entry) => entry.name);
        const manager = packageManager(files);
        const scripts: RepoScript[] = [];
        if (files.includes("package.json")) scripts.push(...packageScripts(await readFileText(where.path, "package.json").catch(() => ""), manager));
        for (const make of ["Makefile", "makefile"]) if (files.includes(make)) scripts.push(...makeTargets(await readFileText(where.path, make).catch(() => "")));
        return { scripts, files };
      })();
      scriptsCache.current.set(where.path, found);
      // Read again after a minute: a script added to package.json shows up without a restart.
      window.setTimeout(() => scriptsCache.current.delete(where.path), 60_000);
    }
    return found;
  };
  const [scripts, setScripts] = useState<{ path: string; list: RepoScript[] } | null>(null);
  const wantsScripts = /^\/run\s/i.test(draft) && !!repo;
  useEffect(() => {
    if (!wantsScripts || !repo || scripts?.path === repo.path) return;
    let alive = true;
    void loadScripts(repo).then(({ scripts: list }) => alive && setScripts({ path: repo.path, list }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsScripts, repo?.path]);

  // ── /goal ──────────────────────────────────────────────────────────────────────────────────
  useEffect(() => useChatPinsStore.getState().ensureLoaded(conversationId), [conversationId]);
  const pins = useChatPinsStore((s) => s.byChat[conversationId] ?? NO_PINS);
  const instructions = pins.find((pin) => pin.kind === "text");
  const goal = useMemo<ChatGoal | null>(() => (instructions?.kind === "text" ? goalOf(instructions.text) : null), [instructions]);
  const setGoal = (next: ChatGoal | null) => {
    const store = useChatPinsStore.getState();
    const current = store.byChat[conversationId] ?? NO_PINS;
    const at = current.findIndex((pin) => pin.kind === "text");
    const own = at >= 0 && current[at].kind === "text" ? current[at].text : "";
    const text = withGoal(own, next);
    if (text.trim()) {
      if (!store.add(conversationId, { kind: "text", text })) pushErrorToast(t("chat.cmd.goalFull"));
    } else if (at >= 0) store.remove(conversationId, at);
    rounds.current = 0;
  };
  const rounds = useRef(0);
  const wasSending = useRef(sending);
  const sawCancel = useRef(false);
  if (cancelling) sawCancel.current = true;
  useEffect(() => {
    const ended = wasSending.current && !sending;
    wasSending.current = sending;
    if (!ended) return;
    const cancelled = sawCancel.current;
    sawCancel.current = false;
    if (!goal?.check || cancelled) return;
    const where = repoRef.current;
    if (!where) return;
    void (async () => {
      const result = await useChatShellStore
        .getState()
        .run(tabKey, { label: `/goal · ${goal.check}`, command: goal.check!, repoName: where.name, repoPath: where.path })
        .catch(() => null);
      if (!result) return;
      if (result.code === 0) {
        toast(t("chat.cmd.goalMet", { goal: goal.text }), "success");
        setGoal(null);
        return;
      }
      if (rounds.current >= GOAL_MAX_ROUNDS) {
        toast(t("chat.cmd.goalGaveUp", { n: GOAL_MAX_ROUNDS }));
        return;
      }
      rounds.current += 1;
      const doc = outputDocument({ command: goal.check!, repo: where.name, code: result.code, millis: result.millis, stopped: result.stopped, output: testFailures(result.output, result.code) });
      const file = await attachText(outputFileName(goal.check!, "objetivo"), doc);
      if (!file) return;
      live.current.ops.current.send(t("chat.cmd.goalAgain", { command: goal.check!, code: result.code ?? "—", n: rounds.current, max: GOAL_MAX_ROUNDS }), null);
      live.current.onSent();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sending]);

  // ── Captures (`+`) ─────────────────────────────────────────────────────────────────────────
  const capture = async (what: CaptureKind, text: string) => {
    const body = text.trim() || (what === "note" ? (live.current.lastAnswer ?? "") : "");
    if (!body) {
      pushErrorToast(t("chat.cmd.captureEmpty"));
      return;
    }
    if (what === "postit" || what === "task") {
      const store = usePostitsStore.getState();
      const id = store.add(window.innerWidth, window.innerHeight);
      store.update(id, { text: what === "task" ? `☐ ${body}` : body });
      store.show();
      toast(t(what === "task" ? "chat.cmd.taskSaved" : "chat.cmd.postitSaved"), "success");
      return;
    }
    if (what === "prompt") {
      if (!workspaceId) return;
      const { outcome, name } = await useSavedPromptsStore.getState().saveNew(workspaceId, suggestPromptName(body), body);
      if (outcome === "ok") toast(t("chat.promptSaved", { name }), "success");
      else pushErrorToast(t(PROMPT_ERROR[outcome], { max: MAX_SAVED_PROMPTS }));
      return;
    }
    if (!workspaceId) return;
    const notes = useNotesStore.getState();
    if (notes.workspaceId !== workspaceId) await notes.setWorkspace(workspaceId);
    const title = body.split("\n").find((line) => line.trim())?.replace(/^#+\s*/, "").slice(0, 80) || t("notes.untitled");
    const template = { id: "", workspace_id: workspaceId, name: title, description: "", icon: "", content: body, tags: [] } as unknown as NoteTemplate;
    if (await useNotesStore.getState().createNote(null, template)) toast(t("chat.cmd.noteSaved", { title }), "success");
  };

  // ── `#` references at the caret ────────────────────────────────────────────────────────────
  const refQuery = useMemo(() => {
    const before = draft.slice(0, caret);
    const m = before.match(/(^|[\s(,;])#([\w-]*)$/);
    // `# ` at the start of a line is a heading: only a `#` with something after it, or one inside a line.
    if (!m) return null;
    if (m[1] === "" && before.length === 1 && draft[1] === " ") return null;
    return { text: m[2].toLowerCase(), from: before.length - m[2].length - 1 };
  }, [draft, caret]);

  const insertRef = (token: string) => {
    const q = refQuery;
    if (!q) return;
    const before = draft.slice(0, q.from);
    const after = draft.slice(caret);
    setDraft(`${before}#${token}${after.startsWith(" ") ? "" : " "}${after}`);
  };

  // ── `:` commands ───────────────────────────────────────────────────────────────────────────
  // `:repo` lists every workspace's repositories: read the lists this window lacks once `:` is typed.
  const [listsRead, setListsRead] = useState(0);
  useEffect(() => {
    if (prefix !== ":") return;
    const bump = () => setListsRead((n) => n + 1);
    ensureAllProjectLists(bump);
    // `:notes open …` lists the notes: drawn again once a list arrives.
    return onItemsRead(bump);
  }, [prefix]);

  // ── `/mcp` ─────────────────────────────────────────────────────────────────────────────────
  const wantsMcp = /^\/mcp(\s|$)/i.test(draft.trimStart());
  const [mcpServers, setMcpServers] = useState<McpServerView[] | null>(null);
  const mcpScopeKey = JSON.stringify(args.mcpScope ?? {});
  const readMcpServers = () =>
    chatMcpServers(live.current.provider, live.current.mcpScope ?? { workspaceId })
      .then((list) => {
        setMcpServers(list);
        return list;
      })
      .catch(() => {
        setMcpServers([]);
        return [] as McpServerView[];
      });
  useEffect(() => {
    if (!wantsMcp) return;
    void readMcpServers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsMcp, args.provider, mcpScopeKey]);
  /** The server `/mcp name` names, among those listed. */
  const mcpServerNamed = (name: string, list = mcpServers) => list?.find((server) => server.name.toLowerCase() === name.toLowerCase()) ?? null;
  const mcpTyped = wantsMcp ? splitMcpArgs(draft.trimStart().slice(4)) : null;
  const mcpServerTyped = mcpTyped && mcpServerNamed(mcpTyped.server);
  const [mcpProbe, setMcpProbe] = useState<{ key: string; probe: McpProbe | null } | null>(null);
  const mcpProbeKey = mcpServerTyped?.source === "app" && workspaceId ? `${workspaceId}:${mcpServerTyped.name}` : null;
  useEffect(() => {
    if (!mcpProbeKey || !workspaceId || !mcpServerTyped) return;
    if (mcpProbe?.key === mcpProbeKey) return;
    let alive = true;
    setMcpProbe({ key: mcpProbeKey, probe: null });
    void toolsOf(workspaceId, mcpServerTyped.name)
      .then((probe) => alive && setMcpProbe({ key: mcpProbeKey, probe }))
      .catch((e: unknown) => alive && setMcpProbe({ key: mcpProbeKey, probe: { ok: false, stage: "start", error: String(e), serverName: "", serverVersion: "", protocol: "", transport: "", tools: [], elapsedMs: 0, log: [], stdoutNoise: 0 } }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mcpProbeKey]);

  /** `/mcp server question`: the server on for this conversation, then the question to the model. */
  const askMcp = async (server: McpServerView, question: string) => {
    setDraft("");
    if (!server.enabled && server.togglable) {
      const held = live.current.mcpHeld;
      try {
        if (held) held.onSet(server.key, true);
        else await chatMcpSet(live.current.mcpScope ?? {}, server.key, true);
        toast(t("chat.cmd.mcpOn", { server: server.name }), "success");
      } catch (e) {
        pushErrorToast(String(e));
        return;
      }
    } else if (!server.enabled) {
      pushErrorToast(t("chat.cmd.mcpOff", { server: server.name }));
      return;
    }
    // Never starts with `/`: no CLI takes it for a command of its own.
    live.current.ops.current.send(t("chat.cmd.mcpMessage", { server: server.name, question }), null);
    live.current.onSent();
  };

  /** `/mcp server tool key=value`: the tool run directly, its answer attached to the next message. */
  const callMcp = async (server: McpServerView, tool: string, rawArgs: string) => {
    if (!workspaceId) return;
    const parsed = parseToolArgs(rawArgs);
    if (!parsed.ok) {
      pushErrorToast(t("chat.cmd.mcpBadArgs", { text: parsed.error }));
      return;
    }
    setDraft("");
    toast(t("chat.cmd.mcpCalling", { server: server.name, tool }));
    try {
      const result = await mcpCall(workspaceId, server.name, tool, parsed.value);
      if (!result.ok) {
        pushErrorToast(t("chat.cmd.mcpCallFailed", { server: server.name, tool, error: result.error }));
        return;
      }
      const head = t(result.isError ? "chat.cmd.mcpCallHeaderError" : "chat.cmd.mcpCallHeader", { server: server.name, tool, time: formatMillis(result.elapsedMs) });
      const doc = `# ${head}\n\n\`\`\`json\n${JSON.stringify(parsed.value, null, 2)}\n\`\`\`\n\n${result.text || t("chat.cmd.mcpCallEmpty")}\n`;
      const file = await attachText(callFileName(server.name, tool), doc);
      if (file) {
        if (result.isError) pushErrorToast(t("chat.cmd.mcpCallToolError", { tool, error: result.text.slice(0, 200) }));
        else toast(t("chat.cmd.attachedPlain", { what: `/mcp ${server.name} ${tool}` }), "success");
      }
    } catch (e) {
      const text = String(e);
      pushErrorToast(text.includes("MCP_NOT_DIRECT") ? t("chat.cmd.mcpNotDirect", { server: server.name }) : text);
    }
  };

  // ── Pickers ────────────────────────────────────────────────────────────────────────────────
  const [dismissed, setDismissed] = useState<string | null>(null);
  const picker = useMemo<PickerModel | null>(() => {
    if (dismissed === draft) return null;
    const text = draft.trimStart();
    if (text.startsWith(":") && !text.includes("\n")) {
      const query = text.slice(1);
      if (/^[^\p{L}\p{N}]/u.test(query)) return null;
      // The app's own commands first (`lib/appCommands`): `:notes isle TRANSPORTE`, `:repo api`.
      const commandRows = suggestAppCommands(text, appCommandContextNow()).map<PickerRow>((s) => ({
        key: `cmd:${s.text}`,
        label: s.text,
        mono: true,
        icon: appSuggestionIcon(s),
        detail: appSuggestionDetail(s, t),
        run: () => {
          if (!s.command) {
            setDraft(s.complete);
            return;
          }
          setDraft("");
          void runAppCommand(s.command);
        },
        complete: () => setDraft(s.complete),
      }));
      const foot = t("chat.prefix.app.foot");
      // Past a command's first word, the rest is that command's: the palette's search would only
      // answer the workspace's name with rows that have nothing to do with it.
      if (appCommandTarget(text) && /\s/.test(query)) {
        return { title: t("chat.prefix.app.title"), rows: commandRows, empty: t("chat.prefix.app.noMatch"), foot };
      }
      const items = buildPaletteItems(paletteSourcesNow(t));
      const actionRows: PickerRow[] = filterPaletteItems(items, ["actions", "views", "branches", "projects", "workspaces", "settings", "api", "tools"], query)
        .slice(0, 40)
        .map((item) => ({
          key: `${item.group}:${item.key}`,
          label: item.label,
          detail: item.hint,
          icon: item.icon,
          run: () => {
            setDraft("");
            item.onSelect();
          },
        }));
      return { title: t("chat.prefix.actionsTitle"), rows: [...commandRows, ...actionRows].slice(0, 50), empty: t("chat.prefix.actionsEmpty"), foot };
    }
    if (text.startsWith("+") && !/\s/.test(text.slice(1)) && !/^\+\d/.test(text)) {
      const typed = text.slice(1).toLowerCase();
      const icons: Record<CaptureKind, typeof StickyNote> = { postit: StickyNote, note: NotebookPen, task: ListTodo, prompt: Bookmark };
      const rows = CAPTURE_KINDS.filter((kind) => CAPTURE_WORD[kind].startsWith(typed) || kind.startsWith(typed)).map<PickerRow>((kind) => ({
        key: kind,
        label: `+${CAPTURE_WORD[kind]}`,
        mono: true,
        icon: icons[kind],
        detail: t(`chat.prefix.capture.${kind}`),
        run: () => setDraft(`+${CAPTURE_WORD[kind]} `),
      }));
      return rows.length ? { title: t("chat.prefix.captureTitle"), rows } : null;
    }
    if (wantsMcp && mcpTyped && !text.includes("\n") && /^\/mcp\s/i.test(text)) {
      const { server: name, rest } = mcpTyped;
      const stateOf = (server: McpServerView) =>
        `${server.enabled ? t("chat.prefix.mcpOn") : t("chat.prefix.mcpOff")} · ${t(`chat.prefix.mcpSource.${server.source}`)}${server.status ? ` · ${server.status}` : ""}`;
      const foot = t("chat.prefix.mcpFoot");
      // Still choosing the server: every one that matches, each with whether it is on.
      if (!mcpServerTyped || (!rest && !/\s$/.test(text))) {
        const query = name.toLowerCase();
        const rows = (mcpServers ?? [])
          .filter((server) => server.name.toLowerCase().includes(query))
          .map<PickerRow>((server) => ({
            key: `mcp:${server.key}`,
            label: server.name,
            mono: true,
            icon: Plug,
            detail: stateOf(server),
            run: () => setDraft(`/mcp ${server.name} `),
          }));
        return { title: t("chat.prefix.mcpTitle"), rows, loading: mcpServers === null, empty: t("chat.prefix.mcpEmpty"), foot };
      }
      const server = mcpServerTyped;
      const probe = mcpProbe?.key === mcpProbeKey ? mcpProbe?.probe ?? null : null;
      const tools = probe?.tools ?? [];
      const direct = directTool(rest, tools.map((tool) => tool.name));
      const rows: PickerRow[] = [];
      if (direct) {
        // A tool named: Enter runs it; the rows below say what it takes.
        const tool = tools.find((candidate) => candidate.name === direct.tool)!;
        rows.push({
          key: `mcp-call:${tool.name}`,
          label: t("chat.prefix.mcpRun", { tool: tool.name }),
          icon: Wrench,
          detail: tool.description,
          run: () => void callMcp(server, tool.name, direct.args),
        });
        for (const param of tool.params) {
          rows.push({
            key: `mcp-param:${param.name}`,
            label: `${param.name}=`,
            mono: true,
            detail: [param.required ? t("chat.prefix.mcpRequired") : t("chat.prefix.mcpOptional"), param.kind, param.description].filter(Boolean).join(" · "),
            run: () => setDraft(`${draft.replace(/\s*$/, "")} ${param.name}=`),
          });
        }
        return { title: t("chat.prefix.mcpToolTitle", { server: server.name, tool: tool.name }), rows, foot: t("chat.prefix.mcpCallFoot") };
      }
      if (rest) {
        rows.push({
          key: "mcp-ask",
          label: t("chat.prefix.mcpAsk", { server: server.name }),
          icon: MessageCircleQuestion,
          detail: rest,
          run: () => void askMcp(server, rest),
        });
      }
      const word = rest.split(/\s/)[0]?.toLowerCase() ?? "";
      for (const tool of tools.filter((candidate) => !rest || candidate.name.toLowerCase().includes(word)).slice(0, 40)) {
        rows.push({
          key: `mcp-tool:${tool.name}`,
          label: tool.name,
          mono: true,
          icon: Wrench,
          detail: tool.description || t("chat.prefix.mcpTool"),
          run: () => setDraft(`/mcp ${server.name} ${tool.name} ${argTemplate(tool.params)}`.replace(/\s+$/, " ")),
        });
      }
      const loading = server.source === "app" && !!mcpProbeKey && !probe;
      const note = server.source === "app"
        ? probe && !probe.ok
          ? t("chat.prefix.mcpToolsFailed", { error: probe.error.slice(0, 160) })
          : t("chat.prefix.mcpServerFoot", { server: server.name })
        : t("chat.prefix.mcpCliFoot", { server: server.name });
      return { title: `${server.name} · ${stateOf(server)}`, rows, loading, empty: t("chat.prefix.mcpTypeQuestion"), foot: note };
    }
    const sub = text.match(/^\/(run|logs|repo)\s(.*)$/i);
    if (sub) {
      const which = sub[1].toLowerCase();
      const query = sub[2].trim().toLowerCase();
      if (which === "repo") {
        const rows = repos
          .filter((r) => r.name.toLowerCase().includes(query))
          .map<PickerRow>((r) => ({
            key: r.id,
            label: r.name,
            detail: r.id === repo?.id ? t("chat.prefix.repoCurrent") : r.path,
            icon: FolderGit2,
            run: () => {
              chooseRepo(r.id);
              setDraft("");
              toast(t("chat.cmd.repoSet", { repo: r.name }), "success");
            },
          }));
        return { title: t("chat.prefix.repoTitle"), rows, empty: t("chat.prefix.repoEmpty") };
      }
      if (which === "logs") {
        const services = useServicesStore.getState();
        const rows = services.services
          .filter((service) => !workspaceId || service.workspace_id === workspaceId)
          .filter((service) => service.name.toLowerCase().includes(query))
          .sort((a, b) => Number(isActive(services.runtime[b.id])) - Number(isActive(services.runtime[a.id])))
          .map<PickerRow>((service) => ({
            key: service.id,
            label: service.name,
            detail: isActive(services.runtime[service.id]) ? t("chat.prefix.serviceRunning") : t("chat.prefix.serviceStopped"),
            icon: ScrollText,
            run: () => {
              setDraft("");
              void attachLogs(service.id, service.name);
            },
          }));
        return { title: t("chat.prefix.logsTitle"), rows, empty: t("chat.prefix.logsEmpty") };
      }
      const loading = !scripts || scripts.path !== repo?.path;
      const rows = (loading ? [] : scripts!.list)
        .filter((s) => s.name.toLowerCase().includes(query) || s.command.toLowerCase().includes(query))
        .slice(0, 60)
        .map<PickerRow>((s) => ({
          key: `${s.source}:${s.name}`,
          label: s.name,
          detail: `${s.source} · ${s.detail ?? s.command}`,
          icon: FileCode2,
          run: () => {
            setDraft("");
            const where = needRepo();
            if (where) void runAndAttach(s.command, where, { label: `/run ${s.name}` });
          },
        }));
      return { title: t("chat.prefix.runTitle", { repo: repo?.name ?? "" }), rows, loading, empty: t("chat.prefix.runEmpty"), foot: t("chat.prefix.runFoot") };
    }
    if (refQuery) {
      const q = refQuery.text;
      const rows: PickerRow[] = [];
      const prs = usePrStore.getState().prsByProject;
      const runs = useCiStore.getState().runsByProject;
      for (const r of repos) {
        for (const pr of prs[r.id] ?? []) {
          if (rows.length >= 40) break;
          const token = String(pr.id);
          if (q && !token.startsWith(q) && !pr.title.toLowerCase().includes(q)) continue;
          rows.push({ key: `pr:${r.id}:${token}`, label: `#${token}`, mono: true, detail: `${pr.title} · ${r.name}`, icon: GitPullRequest, run: () => insertRef(token) });
        }
        for (const run of (runs[r.id] ?? []).slice(0, 15)) {
          if (rows.length >= 40) break;
          const token = `ci-${run.number ?? run.id}`;
          if (q && !token.includes(q) && !run.name.toLowerCase().includes(q)) continue;
          rows.push({ key: `run:${r.id}:${run.id}`, label: `#${token}`, mono: true, detail: `${run.name} · ${run.status} · ${run.branch}`, icon: Workflow, run: () => insertRef(token) });
        }
      }
      if (rows.length === 0 && !q) return null;
      return { title: t("chat.prefix.refsTitle"), rows, empty: t("chat.prefix.refsEmpty"), foot: t("chat.prefix.refsFoot") };
    }
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, dismissed, refQuery, repos, repo, scripts, workspaceId, t, listsRead, mcpServers, mcpProbe]);
  const pickerKeys = useRef<((e: KeyboardEvent) => boolean) | null>(null);
  const dismissPicker = () => setDismissed(draft);

  const attachLogs = async (serviceId: string, name: string) => {
    try {
      const log = await serviceLog(serviceId);
      const lines = log.text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").split("\n");
      const kept = lines.slice(-LOG_LINES).join("\n").trim();
      if (!kept) {
        toast(t("chat.cmd.logsEmpty", { name }));
        return;
      }
      if (await attachText(outputFileName(name, "logs"), `# ${t("chat.cmd.logsHeader", { name, n: Math.min(LOG_LINES, lines.length) })}\n\n${kept}\n`))
        toast(t("chat.cmd.attachedPlain", { what: `/logs ${name}` }));
    } catch (e) {
      pushErrorToast(String(e));
    }
  };

  // ── Commands ───────────────────────────────────────────────────────────────────────────────
  const runCommand = (id: ComposerCommand, rawArgs: string) => {
    const a = rawArgs.trim();
    if (!a && COMMANDS_WITH_ARGS.includes(id) && id !== "goal") {
      // Picked or typed bare: the box waits for its words (or its picker opens).
      setDraft(`/${id} `);
      return;
    }
    setDraft("");
    switch (id) {
      case "alternatives":
        // The words after the question are what the backend reads (`chat_iteration::ASK_ALTERNATIVES`):
        // part of the message, so one that waits in the queue or is asked again asks for the same.
        live.current.ops.current.send(`${a}\n\n${t("iterate.alt.ask")}`, null);
        live.current.onSent();
        return;
      case "goal": {
        if (!a) {
          if (goal) toast(t("chat.cmd.goalIs", { goal: goal.text }));
          else setDraft("/goal ");
          return;
        }
        if (/^(off|clear|none)$/i.test(a)) {
          setGoal(null);
          toast(t("chat.cmd.goalCleared"));
          return;
        }
        const next = parseGoal(a);
        if (!next) return;
        setGoal(next);
        toast(t(next.check ? "chat.cmd.goalSetCheck" : "chat.cmd.goalSet", { goal: next.text, command: next.check ?? "" }), "success");
        return;
      }
      case "btw": {
        // A question on the side: a run of its own with the conversation as context, answered
        // above the box while the turn (if one is running) goes on. Neither is written to the chat.
        if (!a) {
          setDraft("/btw ");
          return;
        }
        const { messages, provider, model } = live.current;
        useChatBtwStore.getState().ask(tabKey, {
          question: a,
          context: btwContext(messages),
          provider: provider || null,
          model: model || null,
          workspaceId,
        });
        return;
      }
      case "diff": {
        const where = needRepo();
        if (!where) return;
        const staged = /^(staged|stage|cached)$/i.test(a) ? " --staged" : "";
        void runAndAttach(`git --no-pager diff --stat${staged}; git --no-pager diff${staged}`, where, {
          label: `/diff${staged ? " staged" : ""}`,
          file: staged ? "diff-staged.txt" : "diff.txt",
          emptyIsNothing: t("chat.cmd.diffEmpty", { repo: where.name }),
        });
        return;
      }
      case "status": {
        const where = needRepo();
        if (!where) return;
        void runAndAttach("git status -sb; git --no-pager log --oneline -8", where, { label: "/status", file: "estado-git.txt" });
        return;
      }
      case "problems": {
        const where = needRepo();
        if (!where) return;
        const byOwner = useProblemsStore.getState().byOwner;
        const lines: string[] = [];
        for (const files of Object.values(byOwner)) {
          for (const [path, problems] of Object.entries(files)) {
            if (!path.startsWith(where.path)) continue;
            const rel = path.slice(where.path.length).replace(/^[\\/]+/, "");
            for (const p of problems) lines.push(`${rel}:${p.line}:${p.column} ${p.severity} ${p.message}${p.code ? ` (${p.code})` : ""}${p.source ? ` [${p.source}]` : ""}`);
          }
        }
        if (lines.length === 0) {
          toast(t("chat.cmd.problemsNone", { repo: where.name }));
          return;
        }
        void attachText("problemas.txt", `# ${t("chat.cmd.problemsHeader", { repo: where.name, n: lines.length })}\n\n${lines.slice(0, 400).join("\n")}\n`).then(
          (file) => file && toast(t("chat.cmd.attachedPlain", { what: `/problems (${lines.length})` })),
        );
        return;
      }
      case "term": {
        const where = needRepo();
        if (!where) return;
        const proj = useTerminalStore.getState().byProject[where.id];
        const tabs = (proj?.tabs ?? []).map((tab) => tab.id);
        const order = proj?.focusedId ? [proj.focusedId, ...tabs.filter((id) => id !== proj.focusedId)] : tabs;
        const text = order.map((id) => readTerminalText(id)).find((value) => value && value.trim());
        if (!text) {
          toast(t("chat.cmd.termNone", { repo: where.name }));
          return;
        }
        const kept = text.trimEnd().split("\n").slice(-TERM_LINES).join("\n");
        void attachText("terminal.txt", `# ${t("chat.cmd.termHeader", { repo: where.name, n: TERM_LINES })}\n\n${kept}\n`).then(
          (file) => file && toast(t("chat.cmd.attachedPlain", { what: "/term" })),
        );
        return;
      }
      case "run": {
        const where = needRepo();
        if (!where) return;
        void loadScripts(where).then(({ scripts: list }) => {
          const hit = list.find((s) => s.name.toLowerCase() === a.toLowerCase());
          if (hit) void runAndAttach(hit.command, where, { label: `/run ${hit.name}` });
          else setDraft(`/run ${a}`);
        });
        return;
      }
      case "test": {
        const where = needRepo();
        if (!where) return;
        void loadScripts(where).then(({ scripts: list, files }) => {
          const base = testCommand(list, files);
          if (!base) {
            pushErrorToast(t("chat.cmd.testUnknown", { repo: where.name }));
            return;
          }
          const command = a ? `${base} ${a}` : base;
          void runAndAttach(command, where, { label: `/test${a ? ` ${a}` : ""}`, file: "tests.txt", shape: testFailures });
        });
        return;
      }
      case "pr": {
        const where = needRepo();
        if (!where) return;
        live.current.ops.current.send(t("chat.cmd.prMessage", { repo: where.name }), null);
        live.current.onSent();
        return;
      }
      case "ci": {
        const where = needRepo();
        if (!where) return;
        live.current.ops.current.send(t("chat.cmd.ciMessage", { repo: where.name }), null);
        live.current.onSent();
        return;
      }
      case "logs": {
        const services = useServicesStore.getState().services.filter((s) => !workspaceId || s.workspace_id === workspaceId);
        const hit = services.find((s) => s.name.toLowerCase() === a.toLowerCase());
        if (hit) void attachLogs(hit.id, hit.name);
        else setDraft(`/logs ${a}`);
        return;
      }
      case "mcp": {
        const { server: name, rest } = splitMcpArgs(a);
        void (async () => {
          const list = mcpServers ?? (await readMcpServers());
          const server = mcpServerNamed(name, list);
          if (!server) {
            pushErrorToast(t("chat.cmd.mcpUnknown", { server: name }));
            setDraft(`/mcp ${a}`);
            return;
          }
          if (!rest) {
            setDraft(`/mcp ${server.name} `);
            return;
          }
          if (server.source === "app" && workspaceId) {
            const probe = await toolsOf(workspaceId, server.name).catch(() => null);
            const direct = directTool(rest, probe?.tools.map((tool) => tool.name) ?? []);
            if (direct) return callMcp(server, direct.tool, direct.args);
          }
          return askMcp(server, rest);
        })();
        return;
      }
      case "repo": {
        const hit = repos.find((r) => r.name.toLowerCase() === a.toLowerCase());
        if (hit) {
          chooseRepo(hit.id);
          toast(t("chat.cmd.repoSet", { repo: hit.name }), "success");
        } else setDraft(`/repo ${a}`);
        return;
      }
    }
  };

  /**
   * Takes a draft with a prefix, when it is one: `true` when it was handled here and must not be
   * sent. `mod` is ⌘/Ctrl+Enter — with `!`, run and send the output to the model at once.
   */
  const submit = (text: string, mod: boolean): boolean => {
    const intent = parsePrefix(text, repos);
    if (!intent) return false;
    if (intent.kind === "shell" || intent.kind === "background") {
      const where = (intent.repoId && repos.find((r) => r.id === intent.repoId)) || needRepo();
      if (!where) return true;
      setDraft("");
      if (intent.kind === "background") {
        void useTerminalStore
          .getState()
          .runCommand(where.id, { cwd: where.path, command: intent.command, reuseKey: `chat-bg:${where.id}:${intent.command}`, title: intent.command })
          .then(() => toast(t("chat.cmd.backgroundStarted", { command: intent.command, repo: where.name })))
          .catch((e: unknown) => pushErrorToast(String(e)));
        return true;
      }
      void runAndAttach(intent.command, where, {
        label: `!${intent.command}`,
        send: mod ? t("chat.cmd.shellMessage", { command: intent.command, repo: where.name }) : null,
      });
      return true;
    }
    if (intent.kind === "capture") {
      setDraft("");
      void capture(intent.what, intent.text);
      return true;
    }
    if (intent.kind === "ask") {
      setDraft("");
      void quickAskAsk(intent.text).catch((e: unknown) => pushErrorToast(String(e)));
      return true;
    }
    // `:` with Enter and nothing picked: the command as typed, when it is a whole one; else the first
    // row; else, for a command word whose workspace or repository matches nothing, say so rather
    // than send `:notes isle XYZ` to the model. Anything else (`:)`) is a message.
    if (!text.trimStart().startsWith(":")) return false;
    const command = parseAppCommand(text, appCommandContextNow());
    if (command) {
      setDraft("");
      void runAppCommand(command);
      return true;
    }
    const first = picker?.rows[0];
    if (first) {
      first.run();
      return true;
    }
    if (appCommandTarget(text)) {
      pushErrorToast(t("chat.prefix.app.noMatchToast", { text: text.trim() }));
      return true;
    }
    return false;
  };

  /** What goes to the model for a typed message: its words, then what its `#` references are. */
  // Not after a CLI command (`/review-pr #123`): the CLI gets the line as written, and the note
  // would become part of the command's arguments.
  const outgoing = (text: string) => (/^\/[\p{L}\p{N}_:-]+(\s|$)/u.test(text.trimStart()) ? text : text + refsNote(findRefs(text), repos.map((r) => r.name)));

  return {
    prefix,
    repo,
    chooseRepo,
    picker,
    pickerKeys,
    dismissPicker,
    submit,
    runCommand,
    outgoing,
    goal,
    clearGoal: () => setGoal(null),
  };
}

export type ChatPrefixes = ReturnType<typeof useChatPrefixes>;
