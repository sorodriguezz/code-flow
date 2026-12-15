import { appByKey, appKey, openRailApp, sendRailAppOut, windowForApp } from "./railApps";
import { AppWindow, Briefcase, FolderGit2, Settings, SquareTerminal, type LucideIcon } from "lucide-react";
import type { AppCmd, AppCmdContext, AppCmdSuggestion } from "./appCommands";
import type { AppVerbCall } from "./appVerbs";
import { itemsNow } from "./appCommandItems";
import { requestIslandReturn } from "./islandReturn";
import { SETTINGS_SECTIONS } from "./settingsCatalog";
import { toolById } from "./toolbox/catalog";
import type { Translate } from "../state/languageStore";
import type { TranslationKey } from "./i18n/translations";
import { MAIN_LABEL, WINDOW } from "./windowIdentity";
import { onWindowMessage, sendTo } from "./windowBus";
import { showMainWindow } from "./tauri/windows";
import { listProjects } from "./tauri/commands";
import { useWindowStore } from "../state/windowStore";
import { useWorkspaceStore } from "../state/workspaceStore";
import { REPO_VIEWS, useUiStore, type MainView, type SettingsSectionId } from "../state/uiStore";
import { pushErrorToast } from "../state/toastStore";

/**
 * Carries out a `:` command (`lib/appCommands`).
 *
 * **Routed through the main window.** It holds the rail, the sidebar and the list of windows; a chat
 * island that is asked for `:notes isle TRANSPORTE` hands the command over and the main window
 * opens the island — the same one that would have opened had it been typed there. A verb for an
 * app is then carried out by whichever window holds that app (`lib/appVerbs`): the main window, or
 * the app's island, which owns the app's stores.
 */
export async function runAppCommand(command: AppCmd): Promise<void> {
  if (!WINDOW.main) {
    await sendTo(MAIN_LABEL, { kind: "app-command", to: MAIN_LABEL, command });
    // Something shown *in* the main window: bring it up. An island opens on its own, and a quiet
    // verb (`:flows run Deploy`) shows nothing.
    if (!staysAway(command)) await showMainWindow().catch(() => {});
    return;
  }
  try {
    await runHere(command);
  } catch (e) {
    pushErrorToast(String(e));
  }
}

/** Whether a command typed in an island leaves the main window where it is. */
function staysAway(command: AppCmd): boolean {
  if (command.kind === "app") {
    if (command.isle || command.quiet || command.verb === "back") return true;
    const app = appByKey(command.appKey);
    return !!app && !!windowForApp(app);
  }
  if (command.kind === "repo") return command.isle || !!command.back;
  return false;
}

/** Verbs asked together with `isle`, waiting for their island to say it is listening. */
const pendingVerbs = new Map<string, { call: AppVerbCall; at: number }>();
const PENDING_MS = 30_000;

async function runHere(command: AppCmd): Promise<void> {
  const workspaces = useWorkspaceStore.getState();
  const windows = useWindowStore.getState();

  if (command.kind === "ws") {
    if (workspaces.activeWorkspaceId !== command.workspaceId) workspaces.setActiveWorkspace(command.workspaceId);
    return;
  }

  if (command.kind === "settings") {
    const ui = useUiStore.getState();
    const section = command.section as SettingsSectionId;
    if (command.tab) ui.openSettingsAt(section, command.tab);
    else ui.openSettings(section);
    return;
  }

  if (command.kind === "term") {
    const { runTermVerb } = await import("./appVerbs");
    await runTermVerb(command.verb);
    return;
  }

  if (command.kind === "app") {
    const app = appByKey(command.appKey);
    if (!app) return;
    const call: AppVerbCall | null = command.verb
      ? { appKey: command.appKey, verb: command.verb, arg: command.arg, itemId: command.itemId, workspaceId: command.workspaceId }
      : null;
    // Detaching moves, never duplicates: an app already in an island is that island — brought
    // forward, turned to the workspace asked for, and handed the verb.
    const island = windowForApp(app);
    if (call?.verb === "back") {
      if (island) await requestIslandReturn(island);
      return;
    }
    if (island) {
      if (!command.quiet) await windows.focus(island);
      if (command.workspaceId) await sendTo(island, { kind: "island-workspace", to: island, workspaceId: command.workspaceId });
      if (call) await sendTo(island, { kind: "app-verb", to: island, call });
      return;
    }
    if (command.isle) {
      if (call) pendingVerbs.set(appKey(app), { call, at: Date.now() });
      const moved = await sendRailAppOut(app, command.workspaceId);
      if (!moved) pendingVerbs.delete(appKey(app));
      return;
    }
    if (command.workspaceId && command.workspaceId !== workspaces.activeWorkspaceId) workspaces.setActiveWorkspace(command.workspaceId);
    if (!command.quiet) openRailApp(app);
    if (call) {
      const { runAppVerb } = await import("./appVerbs");
      await runAppVerb(call);
    }
    return;
  }

  if (!useWorkspaceStore.getState().projectsByWorkspace[command.workspaceId]) await workspaces.loadProjects(command.workspaceId);
  const project = useWorkspaceStore.getState().projectsByWorkspace[command.workspaceId]?.find((p) => p.id === command.projectId);
  if (!project) return;
  const window = windows.detachedLabel("repo", project.id);
  if (command.back) {
    if (window) await requestIslandReturn(window);
    return;
  }
  if (window) {
    await windows.focus(window);
    return;
  }
  if (command.isle) {
    const moved = await windows.detach("repo", project.id, project.name, undefined, project.workspace_id);
    // Sidebar's rule: the main window lets go of a repository it has just sent out.
    const now = useWorkspaceStore.getState();
    if (moved && now.activeWorkspaceId === project.workspace_id && now.activeProjectId === project.id) now.setActiveProject("");
    return;
  }
  await workspaces.focusProject(project.workspace_id, project.id);
  const ui = useUiStore.getState();
  if (command.view === "term") {
    ui.returnToRepo();
    const { runTermVerb } = await import("./appVerbs");
    await runTermVerb("new");
  } else if (command.view && (REPO_VIEWS as string[]).includes(command.view)) {
    ui.setActiveView(command.view as MainView);
  } else {
    ui.returnToRepo();
  }
}

/** The main window's half: runs what the islands hand over. */
export function installAppCommands(): void {
  if (!WINDOW.main) return;
  onWindowMessage((message) => {
    if (message.kind === "app-command" && message.to === WINDOW.label) void runAppCommand(message.command);
    else if (message.kind === "app-verb-ready" && message.to === WINDOW.label) {
      // The island a verb was asked with is up: send it the verb.
      const pending = pendingVerbs.get(message.refId);
      pendingVerbs.delete(message.refId);
      if (!pending || Date.now() - pending.at > PENDING_MS) return;
      const island = useWindowStore.getState().satellites.find((w) => w.kind === "app" && w.ref_id === message.refId)?.label;
      if (island) void sendTo(island, { kind: "app-verb", to: island, call: pending.call });
    }
  });
}

/** Repository lists read here for `:repo`, for the workspaces this window's store has not read. Kept
 *  apart from the store on purpose: `loadProjects` also picks a repository for a window that has
 *  none, and an island listing every workspace's must not end up "on" one of them. */
const extraLists: Record<string, ProjectRow[]> = {};
const reading = new Set<string>();

type ProjectRow = { id: string; name: string; workspace_id: string };

/** The context the grammar reads, as the stores hold it now. */
export function appCommandContextNow(): AppCmdContext {
  const { workspaces, projectsByWorkspace, activeWorkspaceId } = useWorkspaceStore.getState();
  return appCommandContext(workspaces, { ...extraLists, ...projectsByWorkspace }, activeWorkspaceId);
}

export function appCommandContext(
  workspaces: readonly { id: string; name: string }[],
  projectsByWorkspace: Record<string, readonly ProjectRow[] | undefined>,
  activeWorkspaceId: string | null,
): AppCmdContext {
  return {
    workspaces: workspaces.map((w) => ({ id: w.id, name: w.name })),
    projects: workspaces.flatMap((w) => (projectsByWorkspace[w.id] ?? []).map((p) => ({ id: p.id, name: p.name, workspaceId: p.workspace_id }))),
    activeWorkspaceId,
    items: itemsNow,
  };
}

/**
 * Reads the repository lists this window has not read yet — `:repo` lists every workspace's. The
 * main window has them already (`prefetchProjectLists`); an island usually does not. `onRead` is
 * called once something new arrived, so the suggestions can be drawn again.
 */
export function ensureAllProjectLists(onRead?: () => void): void {
  const { workspaces, projectsByWorkspace } = useWorkspaceStore.getState();
  for (const w of workspaces) {
    if (projectsByWorkspace[w.id] || extraLists[w.id] || reading.has(w.id)) continue;
    reading.add(w.id);
    void listProjects(w.id)
      .then((rows) => {
        extraLists[w.id] = rows;
        onRead?.();
      })
      .catch(() => {})
      .finally(() => reading.delete(w.id));
  }
}

/** The icon a suggestion's row wears: the app's own, a repository, a workspace. */
export function appSuggestionIcon(s: AppCmdSuggestion): LucideIcon | undefined {
  switch (s.target.kind) {
    case "app":
      if (s.target.app.appKey === "toolbox" && s.verb) return toolById(s.verb.name)?.icon ?? appByKey("toolbox")?.icon;
      return appByKey(s.target.app.appKey)?.icon;
    case "ws":
      return Briefcase;
    case "settings":
      return Settings;
    case "term":
      return SquareTerminal;
    case "repo":
      return s.command?.kind === "repo" && s.command.isle ? AppWindow : FolderGit2;
  }
}

/** What a verb does, in the interface's language. */
function verbText(appName: string, verb: string, t: Translate): string {
  if (verb === "back") return t("appCmd.verb.back");
  if (appName === "tools") {
    const tool = toolById(verb);
    if (tool) return t(tool.titleKey);
  }
  const key = `appCmd.verb.${appName}.${verb}` as TranslationKey;
  const said = t(key);
  return said === key ? verb : said;
}

/**
 * What a suggestion's row says beside the command, in the interface's language — `Notas · abrir una
 * nota · en una isla · TRANSPORTE`. The command itself stays English: only this is translated.
 */
export function appSuggestionDetail(s: AppCmdSuggestion, t: Translate): string {
  const target = s.target;
  if (target.kind === "ws") return s.workspace ? t("chat.prefix.app.wsSwitch") : t("chat.prefix.app.wsWord");
  if (target.kind === "settings") {
    const command = s.command;
    if (command?.kind !== "settings") return t("appCmd.settings.word");
    const section = SETTINGS_SECTIONS.find((x) => x.id === command.section);
    const tab = command.tab ? section?.tabs?.find((x) => x.id === command.tab) : undefined;
    return [t("statusbar.settings"), section ? t(section.labelKey) : null, tab ? t(tab.labelKey) : null].filter(Boolean).join(" · ");
  }
  if (target.kind === "services") return t("appCmd.services.word");
  if (target.kind === "term") {
    const verb = s.command?.kind === "term" ? s.command.verb : undefined;
    return verb ? t(`appCmd.term.${verb}` as TranslationKey) : t("appCmd.term.word");
  }
  if (target.kind === "repo") {
    if (!s.project || s.command?.kind !== "repo") return t("chat.prefix.app.repoWord");
    const parts = [s.workspace?.name ?? ""];
    if (s.command.back) parts.push(t("appCmd.repo.back"));
    else if (s.command.isle) parts.push(t("chat.prefix.app.repoIsle"));
    else parts.push(s.command.view ? t("appCmd.repo.view", { view: s.command.view }) : t("chat.prefix.app.here"));
    return parts.filter(Boolean).join(" · ");
  }
  const app = appByKey(target.app.appKey);
  const parts: string[] = [app ? t(app.labelKey) : target.app.name];
  if (s.verb) parts.push(verbText(target.app.name, s.verb.name, t));
  if (s.item) parts.push(`«${s.item.name}»${s.item.detail ? ` (${s.item.detail})` : ""}`);
  else if (s.adds === "text") parts.push(t("appCmd.adds.text"));
  else if (s.adds === "choice" && !s.command) parts.push(t("appCmd.adds.choice"));
  else if (s.adds === "item" && !s.command) parts.push(t("appCmd.adds.item"));
  if (s.command?.kind === "app" && s.command.isle) parts.push(t("chat.prefix.app.isle"));
  if (s.workspace) parts.push(s.workspace.name);
  return parts.join(" · ");
}
