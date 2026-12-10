import { useMemo } from "react";
import { createLatestWriter } from "./latestWriter";
import { chatQueueKey, queuedMessages } from "../state/chatQueueStore";
import { getSetting, setSetting } from "./tauri/commands";
import { MAIN_LABEL, WINDOW } from "./windowIdentity";
import { onWindowClosing } from "./windowClose";
import { onWindowMessage, sendTo } from "./windowBus";
import { chatIslandRefId, parseChatIslandRef, registerChatIslandHandler, type ChatIslandRef } from "./chatIslandSync";
import { retargetChatSatellite, type SatelliteInfo } from "./tauri/windows";
import {
  type ChatPanelTarget,
  chatTabKey,
  disablePanelPersistence,
  flushDrafts,
  readStoredDraft,
  registerOpenInterceptor,
  useAiPanelStore,
  wsChatTabKey,
  type PanelTab,
} from "../state/aiPanelStore";
import { flushConversationPrefs, useChatStore } from "../state/chatStore";
import { flushWsPrefs, useWorkspaceChatStore, wsChatQueueKey } from "../state/workspaceChatStore";
import { useWindowStore } from "../state/windowStore";
import { useWorkspaceStore } from "../state/workspaceStore";
import { useUiStore } from "../state/uiStore";

/**
 * Chat islands: one assistant conversation — a repository chat or a workspace chat — in a window of
 * its own, several at once, none of them spending the island limit.
 *
 * **Detaching moves it**, as every island does: while the window is open the conversation's tab is
 * not drawn in the main window's panel (`useHeldChatTabKeys`), opening it from anywhere brings the
 * island forward instead (the open interceptor), and when the window closes the tab is back, focused,
 * with whatever the island added read again from disk.
 *
 * An island has no panel. What it would open there — a fork, a new subchat, another chat — is sent
 * to the main window to open. Nothing of the panel's state is written from it either, except its own
 * draft, under a key of its own the main window takes back on return.
 */

/** The island ref of a chat tab, `null` for any other tab. */
export function tabIslandRef(tab: PanelTab): ChatIslandRef | null {
  if (tab.kind === "chat") return { surface: "panel", projectId: tab.projectId, conversationId: tab.conversationId };
  if (tab.kind === "wsChat") return { surface: "ws", workspaceId: tab.workspaceId, conversationId: tab.conversationId };
  return null;
}

/** The panel tab key a chat island's conversation has. */
export function islandTabKey(ref: ChatIslandRef): string {
  return ref.surface === "panel" ? chatTabKey(ref.conversationId) : wsChatTabKey(ref.conversationId);
}

/** Tab keys held by chat islands, given the satellites open. Pure. */
export function heldChatTabKeys(satellites: readonly SatelliteInfo[]): Set<string> {
  const keys = new Set<string>();
  for (const s of satellites) {
    if (s.kind !== "chat" || s.label === WINDOW.label) continue;
    const ref = parseChatIslandRef(s.ref_id);
    if (ref) keys.add(islandTabKey(ref));
  }
  return keys;
}

/** The tab keys the panel must not draw right now, because an island holds them. */
export function useHeldChatTabKeys(): Set<string> {
  const satellites = useWindowStore((s) => s.satellites);
  return useMemo(() => heldChatTabKeys(satellites), [satellites]);
}

function islandLabelFor(key: string): string | null {
  for (const s of useWindowStore.getState().satellites) {
    if (s.kind !== "chat") continue;
    const ref = parseChatIslandRef(s.ref_id);
    if (ref && islandTabKey(ref) === key) return s.label;
  }
  return null;
}

const islandDraftKey = (tabKey: string) => `ai_panel_island_draft:${tabKey}`;

/** Whether the conversation has a turn running — an island is not opened under one. */
export function chatTabBusy(tab: PanelTab): boolean {
  if (tab.kind === "chat") {
    return (
      Boolean(useChatStore.getState().byConversation[tab.conversationId]?.sending) ||
      queuedMessages(chatQueueKey("panel", tab.conversationId)).length > 0
    );
  }
  if (tab.kind === "wsChat") return wsChatBusy(tab.conversationId);
  return false;
}

function wsChatBusy(conversationId: string): boolean {
  return (
    Boolean(useWorkspaceChatStore.getState().byConversation[conversationId]?.sending) ||
    queuedMessages(wsChatQueueKey(conversationId)).length > 0
  );
}

/**
 * The main window's half of a workspace chat island turning to another of its workspace's chats:
 * the conversation another island holds brings that island forward; one running or queued here
 * opens in the panel as it always did, since an island is never opened under a turn; any other
 * turns the island that asked, in its own window. The conversation it showed comes back to its tab
 * (`chatIslandReturned`), and the new one is held (`chatIslandOpened`), as a detach and a close do.
 */
async function turnIsland(from: string, workspaceId: string, conversationId: string): Promise<void> {
  const key = wsChatTabKey(conversationId);
  const target: ChatPanelTarget = { kind: "wsChat", workspaceId, conversationId, focusChainId: null };
  const holder = islandLabelFor(key);
  if (holder) {
    void useWindowStore.getState().focus(holder);
    return;
  }
  const busy = wsChatBusy(conversationId);
  if (busy) {
    useAiPanelStore.getState().open(target);
    return;
  }
  await Promise.all([flushDrafts(), flushWsPrefs()]);
  const listed = useWorkspaceChatStore.getState().listByWorkspace[workspaceId] ?? [];
  const row = listed.find((conversation) => conversation.id === conversationId);
  const window = useWindowStore.getState().satellites.find((satellite) => satellite.label === from);
  const title = row?.title || window?.title || "";
  const refId = chatIslandRefId({ surface: "ws", workspaceId, conversationId });
  await retargetChatSatellite(from, refId, title).catch(() => useAiPanelStore.getState().open(target));
}

/**
 * Whether `tab` may go to an island now — the button's rule and the tear-out's: any chat, a new one
 * included, with no turn running and nothing queued.
 *
 * A new chat used to have to be asked something first, because another window can only read what
 * was written. What a new chat has is its draft and the composer's picks (engine, effort, plan,
 * permissions), and [`openChatIsland`] writes both down before the island boots; the island reads an
 * id with nothing on disk as the empty conversation it is (`ensureLoaded`). The user did not want
 * the wait (2026-12-03).
 */
export function chatTabDetachable(tab: PanelTab): boolean {
  if (tab.kind !== "chat" && tab.kind !== "wsChat") return false;
  return !chatTabBusy(tab);
}

/** «Abrir en una isla», or the tab dragged out of the strip: the conversation of `tab` in a window
 *  of its own — opened at `at` (logical screen px, where the tab was let go) when given. */
export async function openChatIsland(tab: PanelTab, title: string, at?: { x: number; y: number }): Promise<boolean> {
  const ref = tabIslandRef(tab);
  if (!ref || !chatTabDetachable(tab)) return false;
  // The island reads the draft and the composer's picks from disk as it boots.
  await Promise.all([flushDrafts(), flushConversationPrefs(), flushWsPrefs()]);
  return useWindowStore.getState().detach("chat", chatIslandRefId(ref), title, at);
}

let installed = false;

/** Wires the main window (or, in a chat island, the island) — once, from `AiPanel` / the island. */
export function installChatIslands(): void {
  if (installed) return;
  installed = true;

  if (WINDOW.satellite?.kind === "chat") {
    installInIsland();
    return;
  }
  if (!WINDOW.main) return;

  // Opening a conversation an island holds brings the island forward.
  registerOpenInterceptor((target) => {
    if (!target.conversationId) return false;
    const key = target.kind === "chat" ? chatTabKey(target.conversationId) : wsChatTabKey(target.conversationId);
    const label = islandLabelFor(key);
    if (!label) return false;
    void useWindowStore.getState().focus(label);
    return true;
  });

  // What an island asks to have opened.
  onWindowMessage((message) => {
    if (message.kind !== "panel-open" || message.to !== WINDOW.label) return;
    useAiPanelStore.getState().open(message.target);
  });
  onWindowMessage((message) => {
    if (message.kind !== "island-turn" || message.to !== WINDOW.label) return;
    void turnIsland(message.from, message.workspaceId, message.conversationId);
  });

  registerChatIslandHandler({
    opened: () => {
      // Nothing to release: the tab stops being drawn (`useHeldChatTabKeys`) and the turns the island
      // adds are folded in when it returns.
    },
    returned: (ref) => {
      const key = islandTabKey(ref);
      void (async () => {
        // The island's unsent text, if it left any.
        // An envelope, so "the island cleared it" (sent it) is told apart from "never touched it".
        const raw = await getSetting(islandDraftKey(key)).catch(() => null);
        if (raw) {
          try {
            const { text } = JSON.parse(raw) as { text?: unknown };
            if (typeof text === "string") useAiPanelStore.getState().setDraft(key, text);
          } catch {
            // A corrupt envelope is a lost draft, nothing more.
          }
          void setSetting(islandDraftKey(key), "").catch(() => {});
        }
        if (ref.surface === "panel") {
          // A chat that left empty has no copy here worth merging into (or none at all): read whole.
          const chats = useChatStore.getState();
          if (chats.byConversation[ref.conversationId]) {
            await chats.reconcile(ref.projectId, ref.conversationId).catch(() => {});
          } else {
            await chats.ensureLoaded(ref.projectId, ref.conversationId).catch(() => {});
          }
        } else if (useWorkspaceChatStore.getState().byConversation[ref.conversationId]) {
          await useWorkspaceChatStore.getState().ensureLoaded(ref.conversationId, ref.workspaceId).catch(() => {});
        }
        // A new chat that was written in out there is no longer new here: its tab must read it from
        // disk on the next start instead of being dropped as an unwritten blank.
        const session =
          ref.surface === "panel"
            ? useChatStore.getState().byConversation[ref.conversationId]
            : useWorkspaceChatStore.getState().byConversation[ref.conversationId];
        if (session && session.messages.length > 0) useAiPanelStore.getState().markChatStarted(key);
      })();
      // Whatever landed while it was away was read in the island: the main window filed it as unread
      // (the held tab is never "on screen" here), and if the tab is no longer in the strip — a chat
      // born in the island, or one the cap evicted — nothing below would ever focus it and clear it.
      useAiPanelStore.getState().markSeen(key);
      // Back where it was, and on screen.
      const workspaceId =
        ref.surface === "panel" ? useWorkspaceStore.getState().workspaceOfProject(ref.projectId) : ref.workspaceId;
      const panel = useAiPanelStore.getState();
      const open = workspaceId ? (panel.tabsByWorkspace[workspaceId] ?? []).some((t) => t.key === key) : false;
      if (open && workspaceId && workspaceId === useWorkspaceStore.getState().activeWorkspaceId) {
        panel.focus(key, workspaceId);
        useUiStore.getState().openAiPanel();
      }
    },
  });
}

function installInIsland(): void {
  disablePanelPersistence();
  let ref = parseChatIslandRef(WINDOW.satellite?.refId ?? "");
  // Everything the conversation would open in a panel is the main window's to open — but another
  // chat of the same workspace, picked from its history, is asked for here, in this window.
  registerOpenInterceptor((target) => {
    const own = ref && target.conversationId === ref.conversationId;
    if (own) return true;
    const sameWorkspace =
      ref?.surface === "ws" && target.kind === "wsChat" && target.workspaceId === ref.workspaceId && Boolean(target.conversationId);
    if (sameWorkspace && ref?.surface === "ws" && target.conversationId) {
      const turn = { kind: "island-turn" as const, to: MAIN_LABEL, from: WINDOW.label, workspaceId: ref.workspaceId, conversationId: target.conversationId };
      void sendTo(MAIN_LABEL, turn).catch(() => {});
      return true;
    }
    void sendTo(MAIN_LABEL, { kind: "panel-open", to: MAIN_LABEL, target }).catch(() => {});
    return true;
  });
  if (!ref) return;
  // Its own draft, written where the main window will look for it on return — every change on its
  // way to disk at once (no timer), and the close waits for the last one. Both ways out of the window
  // («Volver al panel» and the red button, the OS's close too) are a close request. One writer per
  // conversation shown, so a turn never writes one conversation's draft under another's key.
  let key = islandTabKey(ref);
  const writerFor = (draftOf: string) => createLatestWriter((text: string) => setSetting(islandDraftKey(draftOf), JSON.stringify({ text })));
  let writer = writerFor(key);
  let last = useAiPanelStore.getState().drafts[key] ?? "";
  useAiPanelStore.subscribe((state) => {
    const now = state.drafts[key] ?? "";
    if (now === last) return;
    last = now;
    writer.push(now);
  });
  // Turned to another conversation: the old one's draft is finished off, the new one's read from
  // where the main window wrote it before it turned this window.
  useWindowStore.subscribe((state) => {
    const mine = state.satellites.find((satellite) => satellite.label === WINDOW.label);
    const next = mine ? parseChatIslandRef(mine.ref_id) : null;
    if (!next || !ref || next.conversationId === ref.conversationId) return;
    void writer.flush();
    ref = next;
    key = islandTabKey(next);
    writer = writerFor(key);
    const turnedTo = key;
    void readStoredDraft(turnedTo).then((text) => {
      if (key !== turnedTo) return;
      last = text;
      useAiPanelStore.getState().setDraft(turnedTo, text);
    });
  });
  // A close guard holds the close until the last write is down (`lib/windowClose`).
  onWindowClosing(async () => {
    await writer.flush();
  });
}
