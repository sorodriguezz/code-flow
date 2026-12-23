import { humanizeRaw } from "./rawErrors";
import { useLanguageStore } from "../state/languageStore";
import { useUiStore, type MainView, type SettingsSectionId, viewShown } from "../state/uiStore";
import { registerNotificationAction, type NotificationAction } from "../state/notificationStore";
import { useWorkspaceStore } from "../state/workspaceStore";

/**
 * Small helpers shared by the background jobs that file a notification when they end — model
 * downloads, container jobs, backups, AI runs — so each call site does not grow its own copy of
 * "is the window on screen" or "turn this error into something a person reads".
 */

/** Some part of this window is on screen. */
export const windowVisible = (): boolean => typeof document !== "undefined" && !document.hidden;

/** The user is looking at `view` right now: window on screen, no Settings over it, that view showing. */
export function viewOnScreen(view: MainView): boolean {
  if (!windowVisible()) return false;
  const ui = useUiStore.getState();
  return !ui.settingsOpen && viewShown(ui, view);
}

/** A repository's tab is on screen: `view` showing and `projectId` the open repository. */
export function projectViewOnScreen(view: MainView, projectId: string): boolean {
  return viewOnScreen(view) && useWorkspaceStore.getState().activeProjectId === projectId;
}

/** Settings is open on screen — where the model downloads, the index and the backups live. */
export function settingsOnScreen(): boolean {
  return windowVisible() && useUiStore.getState().settingsOpen;
}

export const activeWorkspaceId = (): string | null => useWorkspaceStore.getState().activeWorkspaceId;

export const workspaceOfProject = (projectId: string | null | undefined): string | null =>
  (projectId ? useWorkspaceStore.getState().workspaceOfProject(projectId) : null) ?? activeWorkspaceId();

/** An error as a notification's `detail`: one line, in plain words where it is a known one, short. */
export function errorDetail(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const firstLine = raw.split("\n").find((line) => line.trim()) ?? raw;
  const plain = humanizeRaw(firstLine.trim(), useLanguageStore.getState().language === "es");
  return plain.length > 240 ? `${plain.slice(0, 237)}…` : plain;
}

/** Joins a name and an error for a row's detail, either of which may be missing. */
export const joinDetail = (...parts: Array<string | null | undefined>): string | undefined => {
  const kept = parts.map((p) => p?.trim()).filter((p): p is string => !!p);
  return kept.length ? kept.join(" — ") : undefined;
};

/**
 * A notification cannot point at a Settings pane (`NotificationTarget` has views, not sections), so
 * work that lives there — model downloads, the knowledge index, training, backups — carries a button
 * that opens it. Registered in the main window by `startBackgroundNotices`.
 */
const SETTINGS_ACTION = "settings.open";

export function settingsButton(section: SettingsSectionId, tab?: string): NotificationAction {
  return { id: SETTINGS_ACTION, labelKey: "notifications.gaps.openSettingsPane", data: tab ? { section, tab } : { section } };
}

export function registerSettingsAction(): void {
  registerNotificationAction(SETTINGS_ACTION, (_item, action) => {
    const section = action.data?.section as SettingsSectionId | undefined;
    if (!section) return;
    const ui = useUiStore.getState();
    if (action.data?.tab) ui.openSettingsAt(section, action.data.tab);
    else ui.openSettings(section);
  });
}
