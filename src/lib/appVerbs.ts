import { resolveByName, type CmdItem } from "./appCommands";
import { readItems } from "./appCommandItems";
import { useWorkspaceStore } from "../state/workspaceStore";
import { useUiStore } from "../state/uiStore";
import { translate } from "../state/languageStore";
import { pushErrorToast, useToastStore } from "../state/toastStore";
import { WINDOW } from "./windowIdentity";
import type { TranslationKey } from "./i18n/translations";

/**
 * What each `:` verb does (`lib/appCommands` is the grammar, `appCommandRun` the routing).
 *
 * **Run in the window that holds the app** — the main window, or the app's island. Each window has
 * its own stores, and an app sent to an island takes its data with it (`registerIslandApp`): opening
 * a request in the main window's API store while the client lives in an island would act on a store
 * nobody sees. So the main window hands an island its verb (`app-verb`) and the island runs it here.
 *
 * Every verb that names an item gets the item's id when the name was found where it was typed, and
 * only the name otherwise (a list that was not read there yet): it is looked up again here, in this
 * window, against what this window reads.
 */

/** One verb for one app, as it travels to the window that runs it. */
export interface AppVerbCall {
  appKey: string;
  verb: string;
  arg?: string;
  itemId?: string;
  /** The workspace it was asked for — `null`: the window's own. */
  workspaceId: string | null;
}

const t = (key: TranslationKey, params?: Record<string, string | number>) => translate(key, params);
const say = (key: TranslationKey, params?: Record<string, string | number>, tone: "success" | "info" = "info") =>
  useToastStore.getState().pushToast(t(key, params), tone);

/** The workspace the verb works in: asked for, or this window's — switched to first when it differs. */
function workspaceFor(call: AppVerbCall): string | null {
  const store = useWorkspaceStore.getState();
  if (call.workspaceId && store.activeWorkspaceId !== call.workspaceId) store.setActiveWorkspace(call.workspaceId);
  return call.workspaceId ?? store.activeWorkspaceId;
}

/** The item a verb names: by id when it came with one, else by name against this window's list. */
async function itemOf(call: AppVerbCall, list: string, workspaceId: string | null): Promise<CmdItem | null> {
  if (call.itemId) return { id: call.itemId, name: call.arg ?? "" };
  const items = await readItems(list, workspaceId);
  const found = items && call.arg ? resolveByName(call.arg, items) : null;
  if (!found) say("appCmd.notFound", { name: call.arg ?? "" });
  return found;
}

/** Puts the view on screen — only in the main window: an island already *is* the app. */
function show(view: Parameters<ReturnType<typeof useUiStore.getState>["setActiveView"]>[0]): void {
  if (WINDOW.main) useUiStore.getState().setActiveView(view);
}

export async function runAppVerb(call: AppVerbCall): Promise<void> {
  try {
    await run(call);
  } catch (e) {
    pushErrorToast(String(e));
  }
}

async function run(call: AppVerbCall): Promise<void> {
  const ws = workspaceFor(call);
  switch (call.appKey) {
    case "notes":
      return notes(call, ws);
    case "diagrams":
      return diagrams(call, ws);
    case "architecture":
      return architecture(call, ws);
    case "design":
      return design(call, ws);
    case "api:requests":
      return client(call, ws);
    case "api:database":
      return database(call, ws);
    case "agents":
      return agents(call, ws);
    case "stories":
      return specs(call, ws);
    case "remote":
      return remote(call, ws);
    case "flows":
      return flows(call, ws);
    case "vault":
      return vault(call);
    case "chat":
      return chat(call);
    case "containers":
      return containers(call);
    case "toolbox":
      return toolbox(call);
  }
}

// ── Notes ──────────────────────────────────────────────────────────────────────────────────────

async function notes(call: AppVerbCall, ws: string | null): Promise<void> {
  const { useNotesStore, ensureNotesStoreLoaded } = await import("../state/notesStore");
  ensureNotesStoreLoaded();
  const store = () => useNotesStore.getState();
  if (ws && store().workspaceId !== ws) await store().setWorkspace(ws);
  switch (call.verb) {
    case "open": {
      const note = await itemOf(call, "notes", ws);
      if (!note || !ws) return;
      const { showNoteHere } = await import("./notesBridge");
      await showNoteHere(ws, note.id);
      return;
    }
    case "new": {
      if (await store().createNote(null)) {
        if (call.arg) {
          store().editDraft({ title: call.arg });
          await store().flush();
        }
      }
      return;
    }
    case "daily":
      await store().openDailyNote();
      return;
    case "meeting": {
      const { startMeetingNote } = await import("../components/notes/meetings/meetingNotes");
      await startMeetingNote(call.arg ?? "", "virtual");
      return;
    }
    case "book": {
      const book = await itemOf(call, "books", ws);
      if (!book) return;
      await store().closeNote();
      store().setBookFilter(book.id);
      return;
    }
    case "search":
      await store().closeNote();
      store().setQuery(call.arg ?? "");
      return;
    case "graph":
    case "grid":
    case "list":
      await store().closeNote();
      store().setGalleryView(call.verb);
      return;
    case "trash":
      await store().openTrash();
      return;
    case "share": {
      const note = await itemOf(call, "notes", ws);
      if (!note) return;
      const { shareNotes } = await import("./notes/noteShare");
      await shareNotes([note.id]);
      return;
    }
    case "import": {
      const { importSharedNotes } = await import("./notes/noteShare");
      await importSharedNotes();
      return;
    }
  }
}

// ── Diagrams, Architecture, Design ─────────────────────────────────────────────────────────────

const DIAGRAM_FORMAT: Record<string, string> = { drawio: "mxgraph", dbml: "dbml", excalidraw: "excalidraw", mermaid: "mermaid", archify: "archify" };

async function diagrams(call: AppVerbCall, ws: string | null): Promise<void> {
  const { useDiagramsStore, ensureDiagramsStoreLoaded } = await import("../state/diagramsStore");
  ensureDiagramsStoreLoaded();
  const store = () => useDiagramsStore.getState();
  if (ws && store().workspaceId !== ws) await store().setWorkspace(ws);
  switch (call.verb) {
    case "open": {
      const diagram = await itemOf(call, "diagrams", ws);
      if (!diagram || !ws) return;
      const { showDiagramHere } = await import("./dbmlBridge");
      await showDiagramHere(ws, diagram.id);
      return;
    }
    case "new":
      await store().createDiagram(null, undefined, call.arg ? DIAGRAM_FORMAT[call.arg] : undefined);
      return;
    case "search":
      store().closeDiagram();
      store().setQuery(call.arg ?? "");
      return;
    case "import":
      await store().importDiagram(null);
      return;
    case "grid":
    case "list":
      store().closeDiagram();
      store().setGalleryView(call.verb);
      return;
    case "ai":
      store().setAiOpen(true);
      return;
  }
}

async function architecture(call: AppVerbCall, ws: string | null): Promise<void> {
  const { useArchitectureStore, ensureArchitectureStoreLoaded } = await import("../state/architectureStore");
  const { useArchitectureViewStore } = await import("../state/architectureViewStore");
  ensureArchitectureStoreLoaded();
  const store = () => useArchitectureStore.getState();
  if (ws && store().workspaceId !== ws) await store().setWorkspace(ws);
  switch (call.verb) {
    case "open": {
      const doc = await itemOf(call, "arch", ws);
      if (!doc || !ws) return;
      const { showArchitectureHere } = await import("./dbmlBridge");
      await showArchitectureHere(ws, doc.id);
      return;
    }
    case "new":
      await store().create(call.arg || undefined);
      return;
    case "diagram":
    case "review":
    case "simulate":
    case "decisions":
    case "ask":
      useArchitectureViewStore.getState().setLens(call.verb);
      return;
  }
}

async function design(call: AppVerbCall, ws: string | null): Promise<void> {
  const { useDesignStore } = await import("../state/designStore");
  const store = () => useDesignStore.getState();
  // Design reads its list only when its view asks: a verb asks first.
  if (ws && store().workspaceId !== ws) await store().load(ws);
  else if (ws && store().list.length === 0) await store().load(ws);
  switch (call.verb) {
    case "open": {
      const found = await itemOf(call, "designs", ws);
      if (found) await store().open(found.id);
      return;
    }
    case "new":
      await store().create(call.arg || t("appCmd.untitledDesign"));
      return;
    case "prototype": {
      const found = call.arg ? await itemOf(call, "designs", ws) : store().current ? { id: store().current!.id, name: store().current!.name } : null;
      if (!found) {
        if (!call.arg) say("appCmd.noDesignOpen");
        return;
      }
      const [{ openSatellite }, { prototypeWindowRef }] = await Promise.all([import("./tauri/windows"), import("../components/design/PrototypeWindow")]);
      await openSatellite("app", prototypeWindowRef(found.id), `${t("design.prototypeWindow")} · ${found.name}`, ws);
      return;
    }
    case "flow":
      store().setMode("flow");
      return;
    case "canvas":
      store().setMode("design");
      return;
  }
}

// ── API client and databases ───────────────────────────────────────────────────────────────────

async function client(call: AppVerbCall, ws: string | null): Promise<void> {
  const { useApiStore, ensureApiStoreLoaded } = await import("../state/apiStore");
  if (WINDOW.main) useUiStore.getState().openApiWorkspace("requests");
  await ensureApiStoreLoaded();
  const store = () => useApiStore.getState();
  if (ws && store().workspaceId !== ws) await store().setWorkspace(ws);
  const modal = async (m: Parameters<ReturnType<typeof import("../state/apiModalStore").useApiModalStore.getState>["openApiModal"]>[0]) => {
    const { useApiModalStore } = await import("../state/apiModalStore");
    useApiModalStore.getState().openApiModal(m);
  };
  const tree = async (section: "collections" | "environments" | "history") => {
    const { useApiTreeStore } = await import("../state/apiTreeStore");
    useApiTreeStore.getState().setSection(section);
  };
  switch (call.verb) {
    case "open": {
      const request = await itemOf(call, "requests", ws);
      if (request) store().openRequest(request.id);
      return;
    }
    case "new":
      store().openScratchTab((call.arg as Parameters<ReturnType<typeof useApiStore.getState>["openScratchTab"]>[0]) ?? "http");
      return;
    case "collection": {
      const collection = await itemOf(call, "collections", ws);
      if (collection) store().openEntityTab("collection", collection.id);
      return;
    }
    case "run": {
      const collection = await itemOf(call, "collections", ws);
      if (collection) await modal({ kind: "runner", collectionId: collection.id, folderId: null });
      return;
    }
    case "env": {
      const env = await itemOf(call, "environments", ws);
      if (env) {
        await store().setActiveEnvironment(env.id);
        say("appCmd.envSet", { name: env.name }, "success");
      }
      return;
    }
    case "envs":
      await modal({ kind: "environments" });
      return;
    case "import":
      await modal({ kind: "import" });
      return;
    case "cookies":
      await modal({ kind: "cookies" });
      return;
    case "collections":
    case "history":
      await tree(call.verb);
      return;
    case "send":
    case "save": {
      const { useApiCommandStore } = await import("../state/apiCommandStore");
      if (!useApiCommandStore.getState().send(call.verb)) say("appCmd.noRequestOpen");
      return;
    }
  }
}

async function database(call: AppVerbCall, ws: string | null): Promise<void> {
  const { useDbStore, ensureDbStoreLoaded } = await import("../state/dbStore");
  const ui = useUiStore.getState();
  if (call.verb === "messaging") {
    if (WINDOW.main) ui.openMessaging();
    else ui.setDatabasePart("messaging");
    return;
  }
  // Every other verb is the database half: its modals are drawn only there.
  if (WINDOW.main && !call.verb?.match(/^(connect|disconnect)$/)) ui.openApiWorkspace("database");
  if (!call.verb?.match(/^(connect|disconnect)$/)) ui.setDatabasePart("data");
  await ensureDbStoreLoaded();
  const store = () => useDbStore.getState();
  if (ws && store().workspaceId !== ws) await store().setWorkspace(ws);
  const modal = async (m: Parameters<ReturnType<typeof import("../state/dbModalStore").useDbModalStore.getState>["openDbModal"]>[0]) => {
    const { useDbModalStore } = await import("../state/dbModalStore");
    useDbModalStore.getState().openDbModal(m);
  };
  switch (call.verb) {
    case "open":
    case "console": {
      if (call.verb === "console" && !call.arg) {
        const s = store();
        const id = s.connected[0] ?? s.connections[0]?.id;
        if (id) s.newConsole(id);
        else await modal({ kind: "connections" });
        return;
      }
      const connection = await itemOf(call, "connections", ws);
      if (connection) store().newConsole(connection.id);
      return;
    }
    case "query": {
      const saved = await itemOf(call, "consoles", ws);
      if (!saved) return;
      const row = store().consoles.find((c) => c.id === saved.id);
      if (row) store().openConsole(row.connection_id, row.id);
      return;
    }
    case "connect": {
      const connection = await itemOf(call, "connections", ws);
      if (connection && (await store().connect(connection.id))) say("appCmd.connected", { name: connection.name }, "success");
      return;
    }
    case "disconnect": {
      const connection = await itemOf(call, "connections", ws);
      if (connection) {
        await store().disconnect(connection.id);
        say("appCmd.disconnected", { name: connection.name });
      }
      return;
    }
    case "new":
      await modal({ kind: "connections" });
      return;
    case "find":
      await modal({ kind: "objectSearch" });
      return;
    case "explorer":
    case "history":
    case "files":
      store().setSection(call.verb);
      return;
  }
}

// ── Agents and specs ───────────────────────────────────────────────────────────────────────────

const CREW_SPACE: Record<string, string> = { board: "tablero", teams: "equipos", roster: "agentes", inboxes: "agentes", live: "en-vivo", routines: "rutinas", workshop: "taller" };

async function agents(call: AppVerbCall, ws: string | null): Promise<void> {
  const { useCrewStore } = await import("../components/crew/crewStore");
  const crew = () => useCrewStore.getState();
  const space = call.verb ? CREW_SPACE[call.verb] : undefined;
  if (space) {
    crew().setSpace(space as Parameters<ReturnType<typeof useCrewStore.getState>["setSpace"]>[0]);
    if (call.verb === "inboxes") crew().set({ rosterTab: "bandejas" });
    if (call.verb === "roster") crew().set({ rosterTab: "agentes" });
    return;
  }
  switch (call.verb) {
    case "team": {
      const team = await itemOf(call, "teams", ws);
      if (!team) return;
      crew().set({ selectedTeamId: team.id, selectedMemberId: null });
      crew().setSpace("equipos");
      return;
    }
    case "chat":
    case "call": {
      const team = await itemOf(call, "teams", ws);
      if (!team) return;
      const talk = await import("./agents/talk");
      if (call.verb === "chat") await talk.chatWithTeam(team.id);
      else talk.callTeam(team.id);
      return;
    }
    case "agent": {
      const found = await itemOf(call, "agents", ws);
      if (!found || !ws) return;
      const { useAgentsStore } = await import("../state/agentsStore");
      if (useAgentsStore.getState().workspaceId !== ws) await useAgentsStore.getState().setWorkspace(ws);
      const agent = useAgentsStore.getState().roster.find((a) => a.id === found.id);
      if (!agent) return;
      const { chatWithAgent } = await import("./agents/talk");
      await chatWithAgent(agent);
      return;
    }
    case "launch":
      crew().open({ kind: "launch", ...(call.arg ? { goal: call.arg } : {}) });
      return;
    case "new-agent":
      crew().open({ kind: "wizard" });
      return;
    case "new-team": {
      if (!ws) return;
      const [{ useTeamStore }, { emptyTeam }, { withSandboxDefault }] = await Promise.all([
        import("../state/teamStore"),
        import("../types/team"),
        import("./agents/sandboxDefault"),
      ]);
      const blank = emptyTeam(ws);
      const team = await useTeamStore.getState().saveTeam({ ...blank, policy: await withSandboxDefault(blank.policy), name: call.arg || t("appCmd.untitledTeam") });
      if (team) {
        crew().set({ selectedTeamId: team.id, selectedMemberId: null });
        crew().setSpace("equipos");
      }
      return;
    }
  }
}

async function specs(call: AppVerbCall, ws: string | null): Promise<void> {
  const ui = useUiStore.getState();
  switch (call.verb) {
    case "batches":
    case "review":
    case "wiki":
      if (WINDOW.main) ui.openStories(call.verb);
      else ui.setStoriesMode(call.verb);
      ui.setStoriesFilter(call.verb);
      return;
    case "open": {
      const batch = await itemOf(call, "batches", ws);
      if (!batch || !ws) return;
      if (WINDOW.main) ui.openStories("batches");
      else ui.setStoriesMode("batches");
      const { useStoriesStore } = await import("../state/storiesStore");
      if (useStoriesStore.getState().workspaceId !== ws) await useStoriesStore.getState().setWorkspace(ws);
      await useStoriesStore.getState().select(batch.id);
      return;
    }
    case "page":
    case "new-page": {
      if (!ws) return;
      if (WINDOW.main) ui.openStories("wiki");
      else ui.setStoriesMode("wiki");
      const { useDocsStore } = await import("../state/docsStore");
      if (useDocsStore.getState().workspaceId !== ws) await useDocsStore.getState().setWorkspace(ws);
      if (call.verb === "new-page") {
        await useDocsStore.getState().create("workspace", call.arg || t("appCmd.untitledPage"));
        return;
      }
      const page = await itemOf(call, "pages", ws);
      if (page) await useDocsStore.getState().select(page.id);
      return;
    }
  }
}

// ── Remote, flows ──────────────────────────────────────────────────────────────────────────────

async function remote(call: AppVerbCall, ws: string | null): Promise<void> {
  const { useRemoteStore, ensureRemoteStoreLoaded } = await import("../state/remoteStore");
  ensureRemoteStoreLoaded();
  const store = () => useRemoteStore.getState();
  if (ws && store().workspaceId !== ws) await store().setWorkspace(ws);
  const host = async () => {
    const found = await itemOf(call, "hosts", ws);
    return found ? (store().hosts.find((h) => h.id === found.id) ?? null) : null;
  };
  switch (call.verb) {
    case "open": {
      const row = await host();
      if (!row) return;
      // The host card's own first choice (`useOpenPrimary`): a shell where there is one, else the
      // screen, else its files; one with no address yet opens its details.
      const types = await import("../types/remote");
      const spec = types.parseHostSpec(row);
      if (!types.hasAddress(spec)) store().openDetails(row.id);
      else if (types.isAzureKind(spec.kind)) await store().openAzure(row.id);
      else if (types.capabilities(spec).shell) await store().openSession(row.id);
      else if (types.capabilities(spec).screen) await store().openScreen(row.id);
      else store().openSftp(row.id);
      return;
    }
    case "shell": {
      const row = await host();
      if (row) await store().openSession(row.id);
      return;
    }
    case "sftp": {
      const row = await host();
      if (row) store().openSftp(row.id);
      return;
    }
    case "screen": {
      const row = await host();
      if (row) await store().openScreen(row.id);
      return;
    }
    case "details": {
      const row = await host();
      if (row) store().openDetails(row.id);
      return;
    }
    case "forwards":
      store().openAllForwards();
      return;
    case "log":
      store().openLog();
      return;
    case "new": {
      const row = await store().createHost(call.arg || t("appCmd.untitledHost"), "");
      if (row) store().openDetails(row.id, "connection");
      return;
    }
  }
}

const FLOW_PANES = new Set(["editor", "executions", "tests", "schedule", "tables", "failures"]);

async function flows(call: AppVerbCall, ws: string | null): Promise<void> {
  const { useFlowsStore, ensureFlowsStoreLoaded } = await import("../state/flowsStore");
  const { useFlowRunsStore, ensureFlowRunEvents } = await import("../state/flowRunsStore");
  ensureFlowsStoreLoaded();
  const store = () => useFlowsStore.getState();
  if (ws && store().workspaceId !== ws) await store().setWorkspace(ws);
  if (call.verb && FLOW_PANES.has(call.verb)) {
    useFlowRunsStore.getState().setPane(call.verb as Parameters<ReturnType<typeof useFlowRunsStore.getState>["setPane"]>[0]);
    return;
  }
  switch (call.verb) {
    case "open": {
      const flow = await itemOf(call, "flows", ws);
      if (!flow) return;
      // `openFlow` keeps the pane: a flow opened from the schedule would stay behind it.
      const pane = useFlowRunsStore.getState().pane;
      if (pane === "schedule" || pane === "tables" || pane === "failures") useFlowRunsStore.getState().setPane("editor");
      await store().openFlow(flow.id);
      return;
    }
    case "run": {
      const flow = await itemOf(call, "flows", ws);
      if (!flow) return;
      ensureFlowRunEvents();
      const run = await useFlowRunsStore.getState().start(flow.id, { kind: "full" });
      if (run) say("appCmd.flowStarted", { name: flow.name }, "success");
      else say("appCmd.flowWaits", { name: flow.name });
      return;
    }
    case "enable":
    case "disable": {
      const flow = await itemOf(call, "flows", ws);
      if (flow && (await store().setActive(flow.id, call.verb === "enable"))) say(call.verb === "enable" ? "appCmd.flowEnabled" : "appCmd.flowDisabled", { name: flow.name }, "success");
      return;
    }
    case "new":
      await store().createFlow(null);
      return;
  }
}

// ── Vault, chat, containers, tools ─────────────────────────────────────────────────────────────

async function vault(call: AppVerbCall): Promise<void> {
  const { useVaultStore, ensureVaultStoreLoaded } = await import("../state/vaultStore");
  ensureVaultStoreLoaded();
  const store = () => useVaultStore.getState();
  if (call.verb === "lock") {
    await store().lock();
    say("appCmd.vaultLocked", undefined, "success");
    return;
  }
  if (!store().unlocked) {
    // Without a password where it can: the remembered key, then the fingerprint. Otherwise the
    // vault's own lock screen, which is on screen already, asks.
    const opened = (await store().tryRemembered()) || (store().biometric && (await store().unlockWithBiometric()));
    if (!opened) {
      if (call.verb !== "unlock") say("appCmd.vaultLockedFirst");
      return;
    }
  }
  switch (call.verb) {
    case "open": {
      const found = await itemOf(call, "vault", null);
      if (found) await store().openItem(found.id);
      return;
    }
    case "new": {
      const kind = (call.arg ?? "login") as Parameters<ReturnType<typeof useVaultStore.getState>["createItem"]>[0];
      const id = await store().createItem(kind, t(`vault.kind.${kind}` as TranslationKey), null);
      if (id) {
        await store().openItem(id);
        store().setEditing(true);
      }
      return;
    }
    case "search":
      store().setQuery(call.arg ?? "");
      return;
    case "generate": {
      const password = await store().generatePassword();
      if (password) {
        await store().copySecret(password);
        say("appCmd.passwordCopied", undefined, "success");
      }
      return;
    }
    case "import":
    case "export": {
      const { useVaultModalStore } = await import("../state/vaultModalStore");
      useVaultModalStore.getState().openVaultModal({ kind: call.verb });
      return;
    }
  }
}

async function chat(call: AppVerbCall): Promise<void> {
  if (call.verb === "new") {
    const { useConversationStore } = await import("../state/conversationStore");
    useConversationStore.getState().deselect();
    useUiStore.setState((s) => ({ chatComposerFocus: s.chatComposerFocus + 1 }));
    return;
  }
  if (call.verb === "open") {
    const found = await itemOf(call, "conversations", null);
    if (!found) return;
    const { showChatHere } = await import("./chatBridge");
    await showChatHere(found.id);
  }
}

const RUNTIME: Record<string, string> = { docker: "docker", podman: "podman", kubernetes: "kubernetes", azure: "azure" };

async function containers(call: AppVerbCall): Promise<void> {
  const { useContainersStore } = await import("../state/containersStore");
  const store = () => useContainersStore.getState();
  const runtime = call.verb ? RUNTIME[call.verb] : undefined;
  if (runtime) {
    const section = call.arg ?? (runtime === "azure" ? "resources" : "overview");
    store().setNav({ runtime: runtime as Parameters<ReturnType<typeof useContainersStore.getState>["setNav"]>[0]["runtime"], section });
    return;
  }
  const found = await itemOf(call, "containers", null);
  if (!found) return;
  // The engine whose list it was found in: the one the app is on, else Docker's.
  const rt = (store().nav().runtime && store().nav().runtime !== "azure" && store().nav().runtime !== "kubernetes" ? store().nav().runtime : "docker") as "docker";
  const context = store().contextOf(rt);
  if (call.verb === "logs") {
    store().setNav({ runtime: rt, section: "containers" });
    store().select({ runtime: rt, context, namespace: null, object: "container", id: found.id, name: found.name });
    return;
  }
  if (call.verb === "start" || call.verb === "stop" || call.verb === "restart") {
    await store().act({ runtime: rt, context, object: "container", action: call.verb, ids: [found.id], label: `${call.verb} ${found.name}` });
  }
}

async function toolbox(call: AppVerbCall): Promise<void> {
  const { useToolboxStore } = await import("../state/toolboxStore");
  if (call.verb === "home") useToolboxStore.getState().goHome();
  else if (call.verb) useToolboxStore.getState().open(call.verb);
}

/** `:term` — the main window's terminal dock. */
export async function runTermVerb(verb: string | undefined): Promise<void> {
  const { useTerminalStore } = await import("../state/terminalStore");
  const term = useTerminalStore.getState();
  switch (verb) {
    case undefined:
      term.togglePanel();
      return;
    case "new": {
      const project = useWorkspaceStore.getState().activeProject();
      if (!project) {
        say("appCmd.noRepo");
        return;
      }
      term.showDock("terminal");
      await term.openNew(project.id, project.local_path);
      return;
    }
    case "services":
      term.showDock("services");
      return;
    case "max":
      term.showDock("terminal");
      term.toggleDockMaximized();
      return;
    case "hide":
      term.hidePanel();
      return;
  }
}

export { show as showViewInMain };
