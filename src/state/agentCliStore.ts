import { create } from "zustand";
import { agentCliAnswer, agentCliFocus } from "../lib/tauri/commands";
import {
  announceAskIsland,
  claimAgentCliAsk,
  onAgentCliAnswered,
  onAgentCliAsk,
  onAgentCliAskClaimed,
  onAskIslandReady,
  onAgentCliDone,
  onAgentCliNotify,
  onAgentCliOpen,
  onAgentCliReview,
  type AgentCliAsk,
} from "../lib/tauri/events";
import { CLAIM_GRACE_MS, asksForMain, forgottenBy, heldByIsland, isForIsland } from "../lib/askRouting";
import { parseChatIslandRef } from "../lib/chatIslandSync";
import { WINDOW } from "../lib/windowIdentity";
import { useWindowStore } from "./windowStore";
import { onBrowserShow } from "../lib/tauri/browserCommands";
import { openInCodeFlow } from "../lib/webPreview";
import { focusEditorOn } from "../lib/editorIslands";
import { taskForCwd } from "../lib/agents/terminalTask";
import { isMainWindow } from "../lib/windowIdentity";
import { useAgentsStore } from "./agentsStore";
import { useTaskReviewStore } from "./taskReviewStore";
import { useToastStore } from "./toastStore";
import { useUiStore } from "./uiStore";
import { useWorkspaceStore } from "./workspaceStore";
import { translate } from "./languageStore";

/**
 * The window's half of `cf` — the command an agent runs inside one of this app's shells.
 *
 * What arrives from the endpoint (`src-tauri/src/agentcli.rs`), and the one thing that goes back:
 *
 * - `notify` becomes a line in the app, wherever the user is; `done` the same, said as an agent
 *   finishing (its card on the rail turns Done on the backend's side).
 * - `ask` becomes a question in front of them: Yes or No is the exit code, what they typed is what
 *   `cf ask` prints. The same queue carries `choose` (one of several answers), the guard's
 *   destructive commands, and every use of a saved credential (`secret`, `db`, `http`) — see
 *   `AgentAskModal`. Questions queue — several agents can ask at once (a race is several of them)
 *   and each shell is blocked on its own, so a second one must never take the first one's place.
 * - `review` opens the diff of the task that owns the folder the agent is standing in — the same
 *   match the terminal's own menu makes, so "my worktree" means one thing everywhere.
 * - `open` puts a project's file on screen in the editor, at a line; `browser:show` (an agent's
 *   `browser_open`) a page, where `lib/webPreview` says it goes.
 * - and what the window has in focus goes the other way, so `cf status` can answer.
 *
 * One subscription set, in the main window only: the events reach every window because the endpoint
 * has no business knowing which one is the console.
 *
 * The one exception is a question of a chat that lives in a window of its own (a chat island): that
 * window listens for its own conversation's questions and shows them, and the main window leaves
 * them to it — taking them back if the window never takes one or closes. See `lib/askRouting`.
 */

interface AgentCliState {
  /** The questions `cf ask` is waiting on, oldest first. The first is the one on screen. */
  asks: AgentCliAsk[];
  init: () => void;
  /** Answers the question on screen and shows the next. `yes` is what `cf` exits 0 on; `always` is
   *  "allow in this terminal" where the question offered it. */
  answer: (yes: boolean, text: string, always?: boolean) => void;
}

let started = false;

/** Every question still waiting that this window knows of, oldest first. `asks` is the part of it
 *  this window shows. */
let pending: AgentCliAsk[] = [];
/** Questions a chat's own window said it has on screen. */
const claimed = new Set<string>();
/** Questions the main window has given a chat's own window its time to take. */
const waited = new Set<string>();

/** The conversations that are in a window of their own right now. */
function islandConversations(): Set<string> {
  const held = new Set<string>();
  for (const satellite of useWindowStore.getState().satellites) {
    if (satellite.kind !== "chat") continue;
    const ref = parseChatIslandRef(satellite.ref_id);
    if (ref) held.add(ref.conversationId);
  }
  return held;
}

/** The conversation this window holds, when it is a chat island. */
function ownConversation(): string | null {
  return WINDOW.satellite?.kind === "chat" ? (parseChatIslandRef(WINDOW.satellite.refId)?.conversationId ?? null) : null;
}

/** Puts on screen what this window shows of `pending`. */
function refresh(): void {
  const shown = isMainWindow() ? asksForMain(pending, islandConversations(), claimed, waited) : pending;
  const before = useAgentCliStore.getState().asks;
  if (shown.length === before.length && shown.every((ask, index) => ask === before[index])) return;
  useAgentCliStore.setState({ asks: shown });
}

function settle(id: string): void {
  pending = pending.filter((ask) => ask.id !== id);
  claimed.delete(id);
  waited.delete(id);
  refresh();
}

export const useAgentCliStore = create<AgentCliState>((_set, get) => ({
  asks: [],

  init: () => {
    if (started) return;
    if (!isMainWindow()) {
      // A chat in a window of its own shows its own conversation's questions, and nothing else of
      // `cf`: every other subscription belongs to the main window.
      const conversation = ownConversation();
      if (!conversation) return;
      started = true;
      void onAgentCliAsk((ask) => {
        if (!isForIsland(ask, conversation)) return;
        pending = [...pending, { ...ask, kind: ask.kind ?? "ask" }];
        refresh();
        // Said to the main window, which otherwise shows it itself after a moment.
        void claimAgentCliAsk(ask.id).catch(() => undefined);
        // The question is here: so is the window, not behind the one the backend raised.
        void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().setFocus()).catch(() => undefined);
      });
      void onAgentCliAnswered(settle);
      // This page knows of no question yet: one a page before it took (the window reloaded) is the
      // main window's again.
      void announceAskIsland(conversation).catch(() => undefined);
      return;
    }
    started = true;

    void onAgentCliNotify((text) => {
      // The agent's own words, said as the agent: a line from a process the user started, not an
      // event of the app's.
      useToastStore.getState().pushToast(text, "info");
    });

    void onAgentCliDone(({ text }) => {
      const said = text.trim();
      useToastStore.getState().pushToast(said ? translate("agentcli.doneWith", { text: said }) : translate("agentcli.done"), "info");
    });

    void onAgentCliAsk((ask) => {
      pending = [...pending, { ...ask, kind: ask.kind ?? "ask" }];
      // A chat's own window gets a moment to take its question; if it does not, it is shown here.
      if (heldByIsland(ask, islandConversations())) {
        window.setTimeout(() => {
          waited.add(ask.id);
          refresh();
        }, CLAIM_GRACE_MS);
      } else {
        // Shown here from the start, and it stays: a window its chat moves to afterwards never
        // heard of it, so leaving it to that window would leave it nowhere.
        waited.add(ask.id);
      }
      refresh();
    });
    void onAgentCliAnswered(settle);
    // A chat's window whose page started over has forgotten what it had on screen.
    void onAskIslandReady((conversationId) => {
      for (const id of forgottenBy(pending, conversationId)) {
        claimed.delete(id);
        waited.add(id);
      }
      refresh();
    });
    void onAgentCliAskClaimed((id) => {
      claimed.add(id);
      refresh();
    });
    // A chat's window opened or closed: what it held is shown here again, or left to it.
    useWindowStore.subscribe((state, previous) => {
      if (state.satellites !== previous.satellites) refresh();
    });

    void onAgentCliOpen(({ projectId, path, line }) => {
      void focusEditorOn(projectId).then(() => useUiStore.getState().openInEditor(path, line ?? undefined));
    });

    // An agent's `browser_open` (`browser_tools.rs`): a page put in front of the user, by the same
    // rule as a link.
    void onBrowserShow(({ url }) => openInCodeFlow(url));

    void onAgentCliReview((cwd) => {
      const task = taskForCwd(useAgentsStore.getState().tasks, cwd);
      if (!task) return;
      // The request first — the pane reads it as it lands on the task — then the two moves that put
      // that pane on screen. See `taskReviewStore.openRequest`.
      useTaskReviewStore.getState().requestTab(task.id, "review");
      void useAgentsStore.getState().select(task.id);
      useUiStore.getState().setActiveView("agents");
    });

    // What `cf status` answers. Pushed on change rather than asked for, because the endpoint has no
    // way into the renderer: a subscription per store, each firing only when its own value moves.
    const report = () => {
      const workspace = useWorkspaceStore.getState();
      const agents = useAgentsStore.getState();
      const task = agents.tasks.find((candidate) => candidate.id === agents.selectedId) ?? null;
      void agentCliFocus(
        workspace.activeWorkspaceId ?? "",
        workspace.activeProject()?.name ?? "",
        task?.title ?? "",
      ).catch(() => undefined);
    };
    report();
    useWorkspaceStore.subscribe((state, previous) => {
      if (state.activeWorkspaceId !== previous.activeWorkspaceId || state.activeProjectId !== previous.activeProjectId) {
        report();
      }
    });
    useAgentsStore.subscribe((state, previous) => {
      if (state.selectedId !== previous.selectedId) report();
    });
  },

  answer: (yes, text, always = false) => {
    const [open] = get().asks;
    if (!open) return;
    settle(open.id);
    void agentCliAnswer(open.id, yes, text, always && open.always).catch(() => undefined);
  },
}));

/** Starts the subscriptions from the app shell. Safe to call more than once — see `init`. */
export function startAgentCli(): void {
  useAgentCliStore.getState().init();
}
