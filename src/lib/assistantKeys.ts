import { FOCUS_CHAT_EVENT, openNewChat, openWorkspaceChat } from "./aiPanelNav";
import { INBOX_KEY, NO_WORKSPACE, useAiPanelStore, type PanelTab } from "../state/aiPanelStore";
import { useUiStore } from "../state/uiStore";
import { useWorkspaceStore } from "../state/workspaceStore";

/**
 * The assistant panel from the keyboard: focus the composer of the chat on screen, start a new
 * chat, walk the tabs, switch plan mode. Bound in `lib/shortcuts`, so each shows in the shortcuts
 * list and can be rebound.
 *
 * The decisions are pure functions over the tab strip; the rest reads the stores and acts.
 */

/** Asks the chat tab `key` to switch plan mode — its panel listens (`PanelComposer`). */
export const PLAN_CHAT_EVENT = "cf:toggle-plan-panel-chat";

type TabLike = Pick<PanelTab, "key" | "kind">;

/** The tab key `delta` steps from `active` in the strip — the Inbox first, then the tabs — wrapping. */
export function stepTab(tabs: readonly TabLike[], active: string, delta: number): string {
  const strip = [INBOX_KEY, ...tabs.map((tab) => tab.key)];
  const at = Math.max(0, strip.indexOf(active));
  return strip[(at + delta + strip.length * Math.abs(delta)) % strip.length];
}

/** The chat tab on screen — a repository's or the workspace's — or `null` when the panel shows
 *  something else (the Inbox, a pull request, an analysis). */
export function activeChatTab<T extends TabLike>(tabs: readonly T[], active: string | undefined): T | null {
  const tab = tabs.find((candidate) => candidate.key === active);
  return tab && (tab.kind === "chat" || tab.kind === "wsChat") ? tab : null;
}

function strip(): { workspaceId: string; tabs: PanelTab[]; active: string } {
  const workspaceId = useWorkspaceStore.getState().activeWorkspaceId ?? NO_WORKSPACE;
  const panel = useAiPanelStore.getState();
  return { workspaceId, tabs: panel.tabsByWorkspace[workspaceId] ?? [], active: panel.activeByWorkspace[workspaceId] ?? INBOX_KEY };
}

function focusTab(key: string): void {
  // Two frames: one for the panel to open, one for the tab to be shown.
  requestAnimationFrame(() => requestAnimationFrame(() => window.dispatchEvent(new CustomEvent(FOCUS_CHAT_EVENT, { detail: key }))));
}

/**
 * ⌘L by context. In the Chat app it is that app's composer, as it always was. Anywhere else, with
 * the assistant open on a chat, it is that chat's box — the one beside the code being looked at.
 * With no chat on screen in the panel, the Chat app's, as before.
 */
export function focusComposerByContext(): void {
  const ui = useUiStore.getState();
  const { tabs, active } = strip();
  const chat = ui.activeView !== "chat" && ui.aiPanelOpen ? activeChatTab(tabs, active) : null;
  if (chat) focusTab(chat.key);
  else ui.focusChatComposer();
}

/** A blank chat in the assistant: the open repository's, or the workspace's when none is open. */
export function newAssistantChat(): void {
  const workspaces = useWorkspaceStore.getState();
  const { tabs, active } = strip();
  // From a workspace chat, another workspace chat: the new one is of the kind being used.
  const current = activeChatTab(tabs, active);
  const projectId = current?.kind === "wsChat" ? null : (current?.kind === "chat" ? current.projectId : workspaces.activeProjectId);
  const workspaceId = workspaces.activeWorkspaceId;
  const key = projectId ? openNewChat(projectId) : workspaceId ? openWorkspaceChat(workspaceId) : "";
  if (key) focusTab(key);
}

/** The next (`1`) or previous (`-1`) tab of the assistant, opening the panel if it was shut. */
export function cycleAssistantTab(delta: 1 | -1): void {
  const { workspaceId, tabs, active } = strip();
  const ui = useUiStore.getState();
  // A shut panel opens on the tab it was left on: the first press shows, the next ones walk.
  const next = ui.aiPanelOpen ? stepTab(tabs, active, delta) : active;
  useAiPanelStore.getState().focus(next, workspaceId);
  ui.openAiPanel();
  const tab = activeChatTab(tabs, next);
  if (tab) focusTab(tab.key);
}

/** Plan mode on or off in the chat on screen in the assistant. Nothing without one. */
export function toggleAssistantPlan(): void {
  const { tabs, active } = strip();
  const chat = useUiStore.getState().aiPanelOpen ? activeChatTab(tabs, active) : null;
  if (chat) window.dispatchEvent(new CustomEvent(PLAN_CHAT_EVENT, { detail: chat.key }));
}
