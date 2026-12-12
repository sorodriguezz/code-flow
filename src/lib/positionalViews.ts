import { useLayoutStore } from "../state/layoutStore";
import { useUiStore, REPO_VIEWS, type MainView } from "../state/uiStore";
import { useWorkspaceStore } from "../state/workspaceStore";
import { usePreferencesStore } from "../state/preferencesStore";
import { pipelinesAvailable, useVcsConnectionsStore } from "../state/vcsConnectionsStore";
import { APPS, appKey, openRailApp, type WorkspaceApp } from "./railApps";
import { orderedRepoTabs } from "./repoTabOrder";

/**
 * The keys that reach a screen **by where it sits**, not by which screen it is.
 *
 * ⌘1…9 are the repository's tabs left to right, and ⌘⌥1…9 (Alt+1…9 on Windows) the rail's apps top
 * to bottom, in the order the user arranged them. A key per screen ran out of keys: twenty screens
 * had collected ⌘4…⌘0, ⌘⇧M, ⌘⇧H and seven ⌘⌥ letters nobody could guess (W for Flujos, U for
 * Arquitectura), and those letters were taken from the editor's own VS Code keys. Positions are what
 * every browser and every editor already use, and the numbers appear on the tabs while ⌘ is held,
 * so there is nothing to remember.
 *
 * These two functions are the one definition of "the Nth": the tab strip and the rail draw their
 * numbers from them, and the commands go where they say.
 */

/** The repository tabs on show, left to right — the same filter the tab strip applies. */
export function repoTabsInOrder(): MainView[] {
  const order = useLayoutStore.getState().repoTabOrder;
  const reviewerEnabled = usePreferencesStore.getState().reviewerEnabled;
  const project = useWorkspaceStore.getState().activeProject();
  const pipelines = pipelinesAvailable(project, useVcsConnectionsStore.getState());
  return orderedRepoTabs(
    REPO_VIEWS.map((id) => ({ id })),
    order,
  )
    .map((tab) => tab.id)
    .filter((id) => (id !== "reviewer" || reviewerEnabled) && (id !== "pipelines" || pipelines));
}

/** The rail's apps on show, top to bottom, in the user's order — put-away apps left out. */
export function railAppsInOrder(): WorkspaceApp[] {
  const { railOrder, railHidden } = useLayoutStore.getState();
  const rank = new Map(railOrder.map((key, index) => [key, index]));
  const rankOf = (app: WorkspaceApp) => rank.get(appKey(app)) ?? railOrder.length;
  const away = new Set(railHidden);
  return APPS.slice()
    .sort((a, b) => rankOf(a) - rankOf(b))
    .filter((app) => !away.has(appKey(app)));
}

/** Goes to the Nth repository tab (1-based). Declines (`false`) when there is no Nth. */
export function goToRepoTab(position: number): boolean {
  const view = repoTabsInOrder()[position - 1];
  if (!view) return false;
  // Without a repository there are no repository tabs to go to.
  if (!useWorkspaceStore.getState().activeProject()) return false;
  useUiStore.getState().setActiveView(view);
  return true;
}

/** Opens the Nth rail app (1-based). Declines when there is no Nth. */
export function goToRailApp(position: number): boolean {
  const app = railAppsInOrder()[position - 1];
  if (!app) return false;
  openRailApp(app);
  return true;
}
