import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatModeBadge } from "../chat/ChatModeChip";
import { chatModeOf, nextChatMode } from "../../lib/chatMode";
import { flattenSteers } from "../../lib/chatSteer";
import { answerableIndex, replyAfter } from "../../lib/chatQuestions";
import { Clock, Download, Eraser, FilePen, FolderX, Play, Search, Users, UsersRound } from "lucide-react";
import type { TurnChangePart } from "./TurnReview";
import { useTextMenu } from "../common/TextMenu";
import { workspaceChatSnapshot, type ChatAttachment, type WorkspaceChatSnapshot } from "../../lib/tauri/chatCommands";
import { repoRows } from "../../lib/wsChatRepos";
import { ReposChip } from "./ReposChip";
import { SelectionActions } from "../chat/SelectionActions";
import { appendQuote, passageForNewChat } from "../../lib/quoteSelection";
import { chatQueueKey, useChatQueue } from "../../state/chatQueueStore";
import { openChat, openNewChat, startPanelChatWith } from "../../lib/aiPanelNav";
import { moveChatToApp } from "../../lib/moveChatToApp";
import { openTerminal } from "../../lib/tauri/commands";
import { pushErrorToast } from "../../state/toastStore";
import { useIsQueued, repoHolder } from "../../lib/repoQueue";
import { SYSTEM_ACCOUNT, resolveAccount } from "../../lib/aiAccounts";
import { useScrollFade } from "../chat/useScrollFade";
import { ChatMessageBubble, dayDivider, type ChatBubbleActions, type CodeBlockTarget } from "../chat/ChatMessageBubble";
import { ChatFindBar, useChatFind } from "../chat/ChatFind";
import { copyLastAnswer, escapeIsFree, ownsChatKey } from "../chat/chatKeys";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { promptAction } from "../../state/promptStore";
import { ChatArtifactsMenu } from "../chat/ArtifactCards";
import type { ContextReading } from "../chat/ContextMeter";
import { insertCodeAtCaret, useApplyCodeStore } from "../../lib/codeToEditor";
import { estimateTokens } from "../../lib/contextWindow";
import { sinceEngineCompaction } from "../../lib/engineCompaction";
import { providerCapabilities } from "../../lib/aiProviders";
import { branchChatConversation } from "../../lib/tauri/commands";
import { useRepoChatCompaction } from "./useRepoChatCompaction";
import { usePreferencesStore } from "../../state/preferencesStore";
import { useConversationStore } from "../../state/conversationStore";
import { exportMenuItems, exportRepoConversation } from "../chat/exportChat";
import { ContextMenu } from "../common/ContextMenu";
import { LiveTurn } from "../chat/LiveTurn";
import { laterMessages } from "../../lib/followUps";
import { ComposerControls } from "./ComposerControls";
import { PanelComposer, type ComposerOps } from "./PanelComposer";
import { JumpToLatest, useChatScroll } from "./useChatScroll";
import type { ChatAppCommand } from "../chat/CommandMenu";
import { ChatLineageButtons, SubchatRow, startSubchat } from "./ChatLineage";
import { useChatLineageStore } from "../../state/chatLineageStore";
import { DEFAULT_CHAT_PERMISSIONS } from "../../lib/chatPermissions";
import { useEffortSupported } from "../../lib/useEffortSupport";
import { EMPTY_CHAT, engineFor, loadConversationPrefs, useChatStore, type ChatEngine } from "../../state/chatStore";
import { EMPTY_CONVERSATIONS, useChatHistoryStore } from "../../state/activityStore";
import { useAiRunStore, useRunSettled } from "../../state/aiRunStore";
import { useAiPanelStore } from "../../state/aiPanelStore";
import { useAiProviderStore, useTaskProvider } from "../../state/aiProviderStore";
import { useAccountName, useAiAccountsStore } from "../../state/aiAccountsStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { useRemovedProjectsStore } from "../../state/removedProjectsStore";
import { useLanguageStore, useT } from "../../state/languageStore";
import { ChatPauseBanner, SessionGuardSwitchNote } from "../chat/ChatPauseBanner";
import { useSessionGuardStore } from "../../state/sessionGuardStore";
import { ChatIterationContext } from "../chat/iterate/context";
import { useChatIteration } from "../chat/iterate/useChatIteration";

const NO_PROJECTS: readonly { id: string; name: string; local_path: string }[] = [];

// Lazy, as the editor it diffs in is: a static import put all of Monaco on the boot path, since
// the panel is part of the shell.
const ApplyCodeModal = lazy(() => import("./ApplyCodeModal").then((m) => ({ default: m.ApplyCodeModal })));

/** Whether a question was Claude's own `/compact` — here it is the CLI's, not the app's (see
 *  `CommandSurface`), and it answers with no text: the reply under it says what happened. */
function isCompactCommand(message: { role: string; content: string } | undefined): boolean {
  return message?.role === "user" && /^\/compact(\s|$)/i.test(message.content.trim());
}

const NO_FILES: ChatAttachment[] = [];

/**
 * A conversation with the repository, in its own tab.
 *
 * The same turn machinery as before (`send_chat_message` over `activity_log`, which is also what the
 * paired phone reads), with the conversation rather than the project deciding what is shown — and
 * the behaviour the chat workspace already had and this panel lacked:
 *
 * - **Stop is in the composer**, where the hand is, and the run card above does not repeat it.
 * - **It opens on the newest turn, and follows the reply only while you are at the bottom.**
 *   Coming back to the tab lands on the newest turn too, wherever it was left; reading back no
 *   longer gets yanked down every time a turn lands, and a "jump to latest" pill offers the way back.
 * - **The draft belongs to the conversation** and outlives the tab switch — and a question stopped
 *   while it was queued comes back into the box rather than vanishing.
 * - **The engine belongs to the conversation.** The chip no longer rewrites the chat routing for
 *   every other chat: a pick applies here, and a conversation stays on the engine it has been
 *   answering on even if the routing changes.
 * - **A busy repository is said before sending**, and what is sent waits its turn instead of being
 *   handed back with a toast.
 * - **Enter keeps working while a turn runs.** What is sent then waits above the box and goes out
 *   in order as each answer lands — the chat workspace's queue, over this store's turns (see
 *   `chatQueueStore`). Not the repository wait above: that one is a sent turn waiting for a lease,
 *   this is a message not sent yet.
 */

export function PanelChat({
  tabKey,
  projectId,
  conversationId,
  fresh,
  active,
}: {
  tabKey: string;
  projectId: string;
  conversationId: string;
  fresh: boolean;
  /** This tab is the one on screen. A tab left open stays mounted, hidden (`AiPanel`'s
   *  `KEEP_ALIVE`), and coming back to it is entering the conversation again — see the scrolling. */
  active: boolean;
}) {
  const t = useT();
  const locale = useLanguageStore((s) => s.language) === "es" ? "es-ES" : "en-US";
  const accountName = useAccountName();
  const session = useChatStore((s) => s.byConversation[conversationId]) ?? EMPTY_CHAT;
  const picked = useChatStore((s) => s.engineByConversation[conversationId]);
  const project = useWorkspaceStore((s) =>
    Object.values(s.projectsByWorkspace)
      .flat()
      .find((p) => p.id === projectId) ?? null,
  );
  // A repository removed from CodeFlow: its chats are kept to read, and there is no working copy
  // to run a turn in — the composer gives way to a notice (`RemovedRepoNotice`).
  const removedRepo = useRemovedProjectsStore((s) => (project ? null : s.find(projectId)));
  const workspaceId = useWorkspaceStore((s) => s.workspaceOfProject(projectId)) ?? removedRepo?.workspace_id ?? null;
  // Read when needed rather than subscribed to: the composer owns the box, and a transcript that
  // re-rendered on every keystroke was the cost of this panel holding the draft too.
  const currentDraft = () => useAiPanelStore.getState().drafts[tabKey] ?? "";
  const setDraft = (text: string) => useAiPanelStore.getState().setDraft(tabKey, text);
  /** The composer focused with the caret at the end, once the draft just set has rendered. */
  const focusComposerSoon = () =>
    requestAnimationFrame(() => {
      const box = boxRef.current;
      if (!box) return;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    });
  const queued = useIsQueued(session.sending ? session.runId : null);
  const [exportMenu, setExportMenu] = useState<{ x: number; y: number } | null>(null);
  const cancelling = useAiRunStore((s) => (session.runId ? (s.cancelling[session.runId] ?? false) : false));

  // Read back from disk when this session has not got it — a conversation reopened from history,
  // or restored with its tab after a restart. A blank new chat has nothing to read.
  useEffect(() => {
    if (!fresh) void useChatStore.getState().ensureLoaded(projectId, conversationId);
  }, [fresh, projectId, conversationId]);
  // The engine, account, thinking level and plan flag picked here come back after a restart — also
  // for a tab restored as a blank chat, which `ensureLoaded` is not called for.
  useEffect(() => {
    void loadConversationPrefs();
  }, []);

  // A conversation deleted from history while its tab is open has nothing left behind it: forget it
  // and close the tab, rather than keep showing — or re-create on the next message — something gone.
  // Only a *persisted* one is reconciled: a first turn still running, or stopped, has no row by design.
  const conversations = useChatHistoryStore((s) => s.byProject[projectId] ?? EMPTY_CONVERSATIONS);
  const historyLoaded = useChatHistoryStore((s) => s.loaded[projectId] ?? false);
  const loadHistory = useChatHistoryStore((s) => s.load);
  useEffect(() => {
    if (!historyLoaded) void loadHistory(projectId);
  }, [historyLoaded, loadHistory, projectId]);
  useEffect(() => {
    if (!historyLoaded) return;
    const current = useChatStore.getState().byConversation[conversationId];
    if (!current || current.sending || !current.persisted || current.messages.length === 0) return;
    if (conversations.some((c) => c.session_id === conversationId)) return;
    // A list read before this conversation last changed cannot say it was deleted — a stopped first
    // turn that changed files is persisted without the list being reloaded, and renaming another
    // chat then republished the old list. Read again rather than close a live tab.
    const listedAt = useChatHistoryStore.getState().listedAt[projectId] ?? 0;
    if (listedAt < current.updatedAt) {
      void loadHistory(projectId);
      return;
    }
    useChatStore.getState().discard(conversationId);
    useAiPanelStore.getState().close(tabKey, workspaceId ?? undefined);
  }, [conversations, historyLoaded, conversationId, tabKey, workspaceId, projectId, loadHistory]);

  // A question stopped while queued comes back to where it was typed.
  useEffect(() => {
    if (session.restored === null) return;
    const text = useChatStore.getState().takeRestored(conversationId);
    const draft = currentDraft();
    if (text) setDraft(draft ? `${text}\n${draft}` : text);
  }, [session.restored, conversationId]);

  // ── Engine ────────────────────────────────────────────────────────────────────────────────
  const routedProvider = useTaskProvider("chat");
  const routedModel = useAiProviderStore((s) => s.taskModels.chat ?? s.model);
  const accounts = useAiAccountsStore((s) => s.accounts);
  const taskPins = useAiAccountsStore((s) => s.taskPins);
  const workspaceDefaults = useAiAccountsStore((s) => s.workspaceDefaults);
  const providerDefaults = useAiAccountsStore((s) => s.providerDefaults);
  const engine = engineFor(session, picked);
  const provider = engine?.provider ?? routedProvider;
  const model = engine?.model ?? routedModel;
  const account =
    picked?.account ?? resolveAccount({ accounts, taskPins, workspaceDefaults, providerDefaults }, provider, "chat", workspaceId);
  const effort = useChatStore((s) => s.effortByConversation[conversationId] ?? "");
  const effortSupported = useEffortSupported(provider, model);
  const pickEngine = (nextProvider: string, nextModel: string, nextAccount?: string) => {
    // An account belongs to its provider: moving to another engine without naming one leaves the
    // account to the workspace's own choice rather than carrying a login that engine does not have.
    const kept = nextProvider === provider ? (picked?.account ?? null) : null;
    const next: ChatEngine = { provider: nextProvider, model: nextModel, account: nextAccount ?? kept };
    useChatStore.getState().setEngine(conversationId, next);
  };

  // ── Repository lease ──────────────────────────────────────────────────────────────────────
  // Another conversation, an analysis or a fix in this repository holds the one lease a turn needs.
  // Said before sending; what is sent then waits instead of bouncing.
  const activeRuns = useAiRunStore((s) => s.active);
  const holder = useMemo(
    () => (session.sending ? null : repoHolder(projectId)),
    // `activeRuns` is what changes when a holder comes or goes.
    [projectId, session.sending, activeRuns],
  );

  // ── Scrolling ─────────────────────────────────────────────────────────────────────────────
  const { scrollRef, contentRef, onScroll, toBottom, showJump, newBelow } = useChatScroll({
    conversationId,
    active,
    pulse: [session.messages.length, session.streamText.length, session.sending],
  });

  // ── Composer ──────────────────────────────────────────────────────────────────────────────
  const boxRef = useRef<HTMLTextAreaElement>(null);
  /** A button in the transcript writes the next message; sending it is the user's. */
  const onDraft = useCallback((text: string) => {
    const before = (useAiPanelStore.getState().drafts[tabKey] ?? "").trimEnd();
    useAiPanelStore.getState().setDraft(tabKey, before ? `${before}\n\n${text}` : text);
    requestAnimationFrame(() => boxRef.current?.focus());
  }, [tabKey, boxRef]);
  const settled = useRunSettled(session.runId);
  const busy = session.sending && !settled;
  /** How many of the running turn's messages it answered on their own. */
  const liveLater = session.sending ? laterMessages(session.streamText) : 0;
  /** Plan mode: each turn runs read-only and answers with a plan (see `ai::PLAN_MODE_NOTE`). */
  const planMode = useChatStore((s) => s.planByConversation[conversationId] ?? false);
  const guideMode = useChatStore((s) => s.guideByConversation[conversationId] ?? false);
  /** The mode chip and ⇧Tab: Editar → Plan → Guía → Editar, read from the store at the moment. */
  const cycleMode = () => {
    const s = useChatStore.getState();
    s.setMode(conversationId, nextChatMode(chatModeOf(s.planByConversation[conversationId], s.guideByConversation[conversationId])));
  };

  // ── The other repositories of the workspace this chat was given («repos» chip) ─────────────
  const siblings = useWorkspaceStore((s) => (workspaceId ? s.projectsByWorkspace[workspaceId] : undefined)) ?? NO_PROJECTS;
  const extraPicked = useChatStore((s) => s.reposByConversation[conversationId]);
  // Only the ones still in the workspace: a repository removed since is neither shown nor sent.
  const extraRepos = useMemo(
    () => (extraPicked ?? []).filter((id) => id !== projectId && siblings.some((p) => p.id === id)),
    [extraPicked, siblings, projectId],
  );
  const [snapshot, setSnapshot] = useState<WorkspaceChatSnapshot | null>(null);
  const siblingsKey = siblings.map((p) => `${p.id}:${p.local_path}`).join("|");
  // Branches and missing folders, read when the chat is on screen and between turns — as the
  // workspace chat's chip does. Only worth it when there is something to pick.
  useEffect(() => {
    if (!active || session.sending || !workspaceId || siblings.length < 2) return;
    let live = true;
    void workspaceChatSnapshot(workspaceId).then(
      (next) => live && setSnapshot(next),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [active, session.sending, workspaceId, siblingsKey]);
  const repoChipRows = useMemo(() => repoRows(siblings, snapshot?.repos), [siblings, snapshot?.repos]);
  const extraNames = useMemo(
    () => extraRepos.map((id) => siblings.find((p) => p.id === id)?.name ?? "").filter(Boolean),
    [extraRepos, siblings],
  );
  const permissions = useChatStore((s) => s.permissionsByConversation[conversationId] ?? DEFAULT_CHAT_PERMISSIONS);
  const subagents = useChatStore((s) => s.subagentsByConversation[conversationId]);
  /**
   * The panel's own commands — see `CommandSurface`. Everything else behind a slash is the CLI's.
   *
   * Typed or clicked while a turn runs, `/clear` **waits its turn** (the store's `submit` queues it):
   * the questions already queued were asked of the session they were written in, and only the ones
   * after it should start fresh. `/new` and `/export` act on the tab, not on a turn, and run now.
   */
  const runAppCommand = (command: ChatAppCommand, args = "") => {
    if (command === "compact") {
      // One `/compact`, whatever the engine: Claude compacts inside its own session (sent as the
      // next turn, with what to keep); every other engine is compacted by the app. Before this,
      // `/compact` on Codex or OpenCode was nobody's — Enter opened a terminal.
      if (provider === "claude") {
        useChatStore.getState().submit(projectId, conversationId, args ? `/compact ${args}` : "/compact", { files: [] });
        toBottom();
      } else if (session.persisted && session.messages.length > 0) {
        void compaction.compact();
      } else {
        pushErrorToast(t("chat.compactNothingYet"));
      }
      return;
    }
    if (command === "new") {
      openNewChat(projectId);
    } else if (command === "clear") {
      useChatStore.getState().submit(projectId, conversationId, "/clear", { command: { id: "clear", args: "" } });
    } else if (command === "export") {
      // Said, rather than nothing happening: a conversation is on disk once its first answer is.
      if (!session.persisted || session.messages.length === 0) {
        pushErrorToast(t("chat.exportNothingYet"));
        return;
      }
      const rect = boxRef.current?.getBoundingClientRect();
      setExportMenu({ x: rect ? rect.left + 8 : 16, y: rect ? rect.top - 8 : 16 });
    } else if (command === "move") {
      void moveChatToApp(projectId, conversationId);
    }
  };

  /** «Ejecutar el plan»: plan mode off, and the go-ahead as the next question — the engine resumes
   *  its own session, so the plan it wrote is what it carries out. */
  const runPlan = (guide?: boolean) => {
    useChatStore.getState().setPlan(conversationId, false);
    useChatStore.getState().submit(projectId, conversationId, t(guide ? "assistant.mode.runGuideMessage" : "assistant.runPlanMessage"), { files: [] });
    useAiPanelStore.getState().markChatStarted(tabKey);
    toBottom();
  };
  /** What the card under a model's question sends: the answer, as the next message. */
  const answerQuestion = (text: string) => {
    useChatStore.getState().submit(projectId, conversationId, text, { files: [] });
    useAiPanelStore.getState().markChatStarted(tabKey);
    toBottom();
  };
  // The files waiting in the composer: staged per conversation, and put back after a restart.
  const staged = useChatStore((s) => s.attachments[conversationId]) ?? NO_FILES;
  /** Right-click on a selected passage of the transcript: Copy. */
  const textMenu = useTextMenu();

  /** This conversation's queue — the same strip, and the same rules, as the chat workspace's. Its
   *  names say "message" on purpose: `queued` above is the repository wait, a different thing. */
  const queueKey = chatQueueKey("panel", conversationId);
  /** «Pausar antes de agotar la sesión»: the heavy model this conversation stepped down from. */
  const guardKey = `panel::${projectId}::${conversationId}`;
  const switchedFrom = useSessionGuardStore((s) => s.switched[guardKey] ?? null);
  /** «Pausar»: this conversation's mark, when its last turn was paused (`chat_pause.rs`). */
  const pause = useChatStore((s) => s.pauses[conversationId] ?? null);
  const queuedMessages = useChatQueue(queueKey);
  /** What the shared composer asks of this chat's store — see `ComposerOps`. */
  const composerOps: ComposerOps = {
    send: (text, skill) => useChatStore.getState().submit(projectId, conversationId, text, { skill }),
    isEditing: () => Boolean(useChatStore.getState().editing[conversationId]),
    sendEdit: (text, skill) => useChatStore.getState().submitEdit(projectId, conversationId, text, { skill }),
    cancelEdit: () => useChatStore.getState().cancelEdit(conversationId),
    runAppCommand: (command, args) => runAppCommand(command, args),
    stop: () => {
      const runId = useChatStore.getState().byConversation[conversationId]?.runId;
      if (runId) void useAiRunStore.getState().cancel(runId);
    },
    pause: () => useChatStore.getState().pause(conversationId),
    sendQueuedNow: (id) => useChatStore.getState().sendQueuedNow(projectId, conversationId, id),
    attachPath: (path) => useChatStore.getState().attachFilePath(conversationId, path),
    attachBytes: (name, data) => useChatStore.getState().attachFileBytes(conversationId, name, data),
    removeAttachment: (id) => useChatStore.getState().removeAttachment(conversationId, id),
    discardQueued: (id) => useChatStore.getState().discardQueued(conversationId, id),
    takeQueued: (id) => useChatStore.getState().editQueued(conversationId, id),
    resumeQueue: () => useChatStore.getState().resumeQueue(conversationId, projectId),
    discardAllQueued: () => useChatStore.getState().discardAllQueued(conversationId),
  };
  const mention = useMemo(() => ({ repoPath: project?.local_path ?? null }), [project?.local_path]);

  const repoName = project?.name ?? removedRepo?.name ?? "";
  const lineage = useMemo(
    () => ({ surface: "panel" as const, scopeId: projectId, workspaceId: workspaceId ?? null, conversationId }),
    [projectId, workspaceId, conversationId],
  );
  const lastUser = session.messages.map((m) => m.role).lastIndexOf("user");

  // ── Turn actions ──────────────────────────────────────────────────────────────────────────
  /** «Editar y reenviar»: the question whose text is in the box. Sending it replaces the thread from
   *  that question on (`chatStore.submitEdit`) — the engine session is dropped and the survivors are
   *  replayed — so the line above the box says what is about to be replaced. */
  const editing = useChatStore((s) => s.editing[conversationId]) ?? null;
  /** «Bifurcar desde aquí»: a new conversation with the turns up to this answer, in its own tab.
   *  It starts a fresh engine session, which is told the transcript (`claude_cmd::panel_transcript`). */
  const branchAt = async (createdAt: string) => {
    const fresh = crypto.randomUUID();
    const title = session.title || session.messages[0]?.content.slice(0, 60) || "";
    try {
      const copied = await branchChatConversation(projectId, conversationId, fresh, createdAt, t("assistant.branchTitle", { title }));
      if (copied === 0) return;
      // The fork is a subchat of this one (the backend linked it).
      if (workspaceId) await useChatLineageStore.getState().load(workspaceId, { force: true });
      await openChat(projectId, fresh);
    } catch (e) {
      pushErrorToast(t("assistant.branchFailed", { error: String(e) }));
    }
  };
  /** The handlers the bubbles' actions call — read through a ref, so the actions themselves can be
   *  memoised on the transcript: `ChatMessageBubble` compares its props by reference, and a fresh
   *  object per render would re-draw every turn on every token of the one being written. */
  const openRewind = (index: number) => iteration.openRewind(index);
  const handlers = useRef({ setDraft, pickEngine, answerQuestion, branchAt, openRewind, provider, model, account });
  handlers.current = { setDraft, pickEngine, answerQuestion, branchAt, openRewind, provider, model, account };
  const actions = useMemo(
    () => {
      // The answer whose questions are still open — past a `/compact`, which answers nothing.
      const answerable = answerableIndex(session.messages);
      return session.messages.map((message, index): ChatBubbleActions | undefined => {
        const canAct = !session.sending;
        if (message.isError) {
          const asked = session.messages[index - 1];
          // Asks the same question again, as «Regenerar» does on an answer: the failed turn stays
          // in the transcript and the retry is an ordinary new turn.
          const askAgain =
            canAct && asked?.role === "user"
              ? () => {
                  // The question again with the files it was asked with — not whatever is staged now.
                  // What the model read mid-turn was part of the question: asked again as one message.
                  useChatStore.getState().submit(projectId, conversationId, flattenSteers(asked.content), { files: asked.attachments ?? [] });
                  useAiPanelStore.getState().markChatStarted(tabKey);
                  toBottom();
                }
              : undefined;
          const { provider: runProvider, account: runAccount } = handlers.current;
          return {
            onPickModel: (next) => handlers.current.pickEngine(handlers.current.provider, next),
            onRegenerate: askAgain,
            signIn: {
              provider: runProvider,
              accountId: !runAccount || runAccount === SYSTEM_ACCOUNT ? null : runAccount,
              // The engine is picked synchronously here, so the question asked next runs as it.
              onUseAccount: askAgain
                ? (next) => {
                    handlers.current.pickEngine(handlers.current.provider, handlers.current.model, next ?? SYSTEM_ACCOUNT);
                    askAgain();
                  }
                : undefined,
            },
          };
        }
        if (message.role === "user") {
          return canAct
            ? {
                onEdit: () => {
                  handlers.current.setDraft(flattenSteers(message.content));
                  useChatStore.getState().beginEdit(conversationId, index);
                  requestAnimationFrame(() => boxRef.current?.focus());
                },
                onRewind: () => handlers.current.openRewind(index),
              }
            : undefined;
        }
        const question = session.messages[index - 1];
        const at = message.createdAt;
        return {
          onRegenerate:
            canAct && question?.role === "user"
              ? () => {
                  useChatStore.getState().submit(projectId, conversationId, flattenSteers(question.content), { files: question.attachments ?? [] });
                  useAiPanelStore.getState().markChatStarted(tabKey);
                  toBottom();
                }
              : undefined,
          onBranch: canAct && session.persisted && !message.isCancelled && at ? () => void handlers.current.branchAt(at) : undefined,
          onAnswer: index === answerable && canAct ? (text: string) => handlers.current.answerQuestion(text) : undefined,
          answeredWith: replyAfter(session.messages, index),
          onDraft: index === session.messages.length - 1 ? onDraft : undefined,
        };
      });
    },
    // `toBottom` only touches refs and setters.
    [session.messages, session.sending, session.persisted, projectId, conversationId, tabKey, onDraft],
  );

  // What each answer changed, as the turn-changes card takes it: built once per transcript, so the
  // bubbles (memoised on their props) are handed the same array every render.
  const turnParts = useMemo(
    () =>
      session.messages.map((message): TurnChangePart[] | undefined =>
        message.role === "assistant" && message.changes && project
          ? [
              ...(message.changes.paths.length > 0
                ? [{ repoPath: project.local_path, checkpointId: message.changes.checkpointId, paths: message.changes.paths, ...(message.changes.also?.length ? { repo: project.name } : {}) }]
                : []),
              // The other repositories the chat was given, each with its own restore point.
              ...(message.changes.also ?? []).map((part) => ({ repoPath: part.path, repo: part.repo, checkpointId: part.checkpointId, paths: part.paths })),
            ]
          : undefined,
      ),
    [session.messages, project],
  );

  // ── Plan, comments, going back, alternatives, decisions ───────────────────────────────────
  const iteration = useChatIteration({
    conversationId,
    workspaceId,
    projectId,
    repos: project ? [project] : NO_PROJECTS,
    messages: session.messages,
    sending: session.sending,
    blocked: queuedMessages.length > 0 || !!removedRepo || !!pause,
    planMode,
    changes: turnParts,
    contentRef,
    send: answerQuestion,
    setPlanMode: (on) => useChatStore.getState().setPlan(conversationId, on),
    draft: onDraft,
    rewindTo: (index) => useChatStore.getState().rewindTo(projectId, conversationId, index),
    saveCopy: session.persisted
      ? async () => {
          const last = [...session.messages].reverse().find((m) => m.role === "assistant" && !m.isCancelled && m.createdAt);
          if (!last?.createdAt) return;
          const title = session.title || session.messages[0]?.content.slice(0, 60) || "";
          await branchChatConversation(projectId, conversationId, crypto.randomUUID(), last.createdAt, t("iterate.rewind.copyTitle", { title }));
          await useChatHistoryStore.getState().load(projectId);
          if (workspaceId) await useChatLineageStore.getState().load(workspaceId, { force: true });
        }
      : undefined,
  });

  // Where a pinned file may come from: this chat's repository.
  const pinProjects = useMemo(() => (project ? [project] : []), [project]);
  /** Where `!` and the repository commands run: this chat's repository. */
  const shellRepos = useMemo(() => (project ? [{ id: project.id, name: project.name, path: project.local_path }] : []), [project]);

  // ── Code blocks → editor ──────────────────────────────────────────────────────────────────
  const codeTarget = useMemo<CodeBlockTarget>(
    () => ({
      insert: (code) => insertCodeAtCaret(projectId, code),
      apply: (code, path) => useApplyCodeStore.getState().open({ tabKey, projectId, code, path }),
      projectId,
    }),
    [projectId, tabKey],
  );
  const applyRequest = useApplyCodeStore((s) => (s.request?.tabKey === tabKey ? s.request : null));

  // ── Context ───────────────────────────────────────────────────────────────────────────────
  const windowByModel = useConversationStore((s) => s.windowByModel);
  const meterModel = session.model ?? model;
  useEffect(() => {
    if (meterModel) useConversationStore.getState().ensureContextWindow(meterModel);
  }, [meterModel]);
  // Announced politely to a screen reader: that a reply is coming and that it is in — never the
  // streamed text itself, which would be read out token by token.
  const [liveStatus, setLiveStatus] = useState("");
  const announced = useRef(busy);
  useEffect(() => {
    if (announced.current === busy) return;
    announced.current = busy;
    setLiveStatus(busy ? t("assistant.liveResponding") : t("assistant.liveReady"));
  }, [busy, t]);
  const wasSending = useRef(session.sending);
  useEffect(() => {
    if (wasSending.current && !session.sending && meterModel) useConversationStore.getState().ensureContextWindow(meterModel, true);
    wasSending.current = session.sending;
  }, [session.sending, meterModel]);
  const autoCompactEnabled = usePreferencesStore((s) => s.chatAutoCompactEnabled);
  const compaction = useRepoChatCompaction({
    projectId,
    conversationId,
    workspaceId,
    title: session.title || session.messages[0]?.content.slice(0, 60) || "",
    engine,
    sending: session.sending,
    hasTurns: session.persisted && session.messages.length > 0,
  });
  /** How full the engine's context is — measured when the engine said (Claude), else counted from
   *  the turns since the last `/clear`, which is what a fresh session is told again. */
  const contextReading = useMemo<ContextReading | undefined>(() => {
    if (session.messages.length === 0) return undefined;
    const since = session.messages.map((m) => !!m.contextReset).lastIndexOf(true);
    // Past Claude's own compaction, what it kept and the turns after — not the turns it summarised.
    const engine = sinceEngineCompaction(since < 0 ? session.messages : session.messages.slice(since), !!session.sessionId);
    const counted = engine.messages.map((m) => m.content).join("\n\n");
    const measured = session.resetPending ? null : session.contextTokens;
    const estimated = engine.base + estimateTokens(counted);
    return {
      tokens: measured ?? estimated,
      measured: measured !== null,
      // So the panel can say how much of a measured prompt is the conversation and how much is the
      // CLI's own system prompt, tools and skills — see `contextSplit`.
      conversationTokens: estimated,
      window: meterModel ? (windowByModel[meterModel] ?? null) : null,
      resumes: providerCapabilities(provider).resumesSessions && Boolean(session.sessionId) && !session.resetPending,
      compactedTurns: compaction.compaction?.turns ?? 0,
      // An engine told the conversation on every turn is compacted on the way once it no longer
      // fits (`send_chat_message`); one with a session carries it and is left to the button.
      autoCompacts: autoCompactEnabled && !providerCapabilities(provider).resumesSessions,
      summary: compaction.compaction?.summary ?? "",
      compacting: compaction.compacting,
      sentKey: conversationId,
      // Claude compacts inside its own session: `/compact`, sent as the next turn. Every other
      // engine is compacted by the app (`useRepoChatCompaction`).
      onCompact:
        provider === "claude"
          ? () => {
              useChatStore.getState().submit(projectId, conversationId, "/compact", { files: [] });
              toBottom();
            }
          : session.persisted
            ? () => void compaction.compact()
            : undefined,
      onUncompact: () => void compaction.uncompact(),
    };
  }, [session.messages, session.contextTokens, session.resetPending, session.sessionId, session.persisted, provider, meterModel, windowByModel, projectId, conversationId, compaction.compaction, compaction.compacting, compaction.compact, compaction.uncompact, autoCompactEnabled]);

  // ── Find ──────────────────────────────────────────────────────────────────────────────────
  const rootRef = useRef<HTMLDivElement>(null);
  const find = useChatFind({ rootRef, contentRef, scrollRef, conversationId });
  useScrollFade(scrollRef, contentRef);

  // ── Keys ──────────────────────────────────────────────────────────────────────────────────
  // This chat's share of the chat keys (`lib/shortcutCatalog/ai`): ⌘N and ⌘P are the panel's
  // (`AiPanel`), ⌘U, ⌘/ and ⇧Tab the composer's, ⌘F the find bar's. Only for the tab on screen, and
  // only with the focus in the panel (`ownsChatKey`).
  const mine = (event: KeyboardEvent) => ownsChatKey(rootRef.current, event);
  useShortcutHandlers(
    {
      "chat.copyLastAnswer": (event) => mine(event) && copyLastAnswer(session.messages),
      "chat.rename": (event) => {
        if (!mine(event) || !session.persisted) return false;
        void promptAction(t("chat.renamePrompt"), { initial: session.title }).then((title) => {
          if (title?.trim()) void useChatHistoryStore.getState().rename(projectId, conversationId, title.trim());
        });
      },
      "chat.export": (event) => {
        if (!mine(event)) return false;
        runAppCommand("export");
      },
      "chat.stop": (event) => {
        // A turn that already answered is not stopped by a key: its processes have their own buttons.
        if (!mine(event) || !busy || !escapeIsFree(event)) return false;
        composerOps.stop();
      },
    },
    { root: rootRef, enabled: active },
  );

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col">
      <ChatFindBar find={find} />
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {liveStatus}
      </div>
      {/* A size container, like the workspace chat's: on a narrow panel the badge and the artifacts
          chip keep their icon and drop their words instead of crowding the repository's name. */}
      <div className="@container flex shrink-0 items-center gap-1.5 border-b border-[var(--cf-border)] px-3 py-1.5 text-[11px] text-[var(--cf-text-muted)]">
        {project && workspaceId && siblings.length > 1 ? (
          <ReposChip
            rows={repoChipRows}
            total={siblings.length}
            scope={extraRepos.length > 0 ? extraRepos : null}
            onScope={(ids) => useChatStore.getState().setRepos(conversationId, ids)}
            locked={projectId}
          />
        ) : (
          <span className="min-w-0 truncate">{repoName}</span>
        )}
        {planMode ? (
          <ChatModeBadge mode={chatModeOf(planMode, guideMode)} />
        ) : (
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[color-mix(in_oklab,var(--cf-warning)_13%,transparent)] px-1.5 py-[3px] text-[10.5px] font-semibold text-[var(--cf-warning)] @[36rem]:py-px"
            title={
              extraNames.length > 0
                ? t("assistant.canEditHintMore", { repo: repoName, others: extraNames.join(", ") })
                : t("assistant.canEditHint", { repo: repoName })
            }
          >
            <FilePen size={9} className="shrink-0" />
            <span className="sr-only @[36rem]:not-sr-only">{t("assistant.canEdit")}</span>
          </span>
        )}
        <span className="ml-auto" />
        {iteration.decisionsMenu}
        <ChatArtifactsMenu workspaceId={workspaceId ?? null} conversationId={conversationId} projectId={projectId} />
        {session.messages.length > 0 && (
          <button
            type="button"
            onClick={find.show}
            title={t("chat.find")}
            aria-label={t("chat.find")}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
          >
            <Search size={12} />
          </button>
        )}
        {/* Out as a file, once there is a conversation on disk to write out — the export reads
            what was recorded, not what this tab happens to be holding. */}
        {session.persisted && session.messages.length > 0 && (
          <button
            type="button"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setExportMenu({ x: rect.right - 4, y: rect.bottom + 2 });
            }}
            title={t("chat.export")}
            aria-label={t("chat.export")}
            aria-haspopup="menu"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
          >
            <Download size={12} />
          </button>
        )}
        <ChatLineageButtons
          scope={lineage}
          title={session.title}
          busy={session.sending || queuedMessages.length > 0}
        />
      </div>
      <SubchatRow scope={lineage} />
      {/* Select a passage of an answer: quote it here or take it to a subchat — the chat workspace's
          bar, the same rules (user request, 2026-11-18). The quote goes into the composer; nothing
          is sent. */}
      <SelectionActions
        scope={scrollRef}
        onQuoteReply={(passage) => {
          setDraft(appendQuote(currentDraft(), passage));
          focusComposerSoon();
        }}
        // No «Explicar / Mejorar / Acortar» here: the chat app keeps them, the panel's chats do not
        // (user ask, 2026-12-01) — quoting and the subchat are what a passage is for beside the code.
        // A subchat of this one, not a stranger: the passage came from here, and the subchat row
        // keeps the way back (user ask, 2026-11-23). Without a workspace to file the link under,
        // a plain new chat.
        onQuoteNewChat={(passage) => {
          const text = passageForNewChat(passage);
          void startSubchat(lineage, text).then((made) => made || startPanelChatWith({ projectId }, text));
        }}
        newChatLabel={t("chat.quoteSubchat")}
        onDecision={(passage) => void iteration.addDecision(passage, "selection")}
      />
      <div
        ref={scrollRef}
        onScroll={onScroll}
        // Focusable, so a click in the transcript puts the focus here and ⌘F finds in this chat.
        tabIndex={-1}
        onContextMenu={textMenu.onText}
        className="cf-paper-scroll cf-scroll-fade relative min-h-0 flex-1 overflow-auto px-3 pb-3 pt-2.5 outline-none"
      >
        {exportMenu && (
          <ContextMenu
            x={exportMenu.x}
            y={exportMenu.y}
            items={exportMenuItems(
              (format, traces) => void exportRepoConversation(projectId, conversationId, repoName, format, traces),
            )}
            onClose={() => setExportMenu(null)}
          />
        )}

        {/* `wrap-anywhere`: see the same class on the Chat app's column (`ChatTranscript`). */}
        <ChatIterationContext.Provider value={iteration.context}>
        <div ref={contentRef} className="space-y-2.5 wrap-anywhere [&>[data-turn=question]:not(:first-child)]:mt-6">
          {session.messages.map((message, i) => {
            const day = dayDivider(message, session.messages[i - 1], locale);
            // A finished turn far off screen is not laid out or painted (`content-visibility`), which
            // is most of a long transcript; the newest turn is left alone so streaming and the
            // follow-the-bottom logic measure real sizes. `auto` remembers the last rendered size.
            const settled = i < session.messages.length - 1;
            return (
              <div
                key={i}
                // Each turn sits in its own box here, so the box carries the question mark the
                // transcript's spacing reads (see `data-turn` in `ChatMessageBubble`).
                data-turn={message.role === "user" ? "question" : undefined}
                className="space-y-2.5"
                style={settled ? { contentVisibility: "auto", containIntrinsicSize: "auto 120px" } : undefined}
              >
                {day && (
                  <div className="flex items-center gap-2 pt-1.5">
                    <div className="h-px flex-1 bg-[var(--cf-border)]" />
                    <span className="text-[10.5px] text-[var(--cf-text-muted)]">{day}</span>
                    <div className="h-px flex-1 bg-[var(--cf-border)]" />
                  </div>
                )}
                {message.accountBreak && (
                  // Where the engine lost the thread: nothing above this line is in its context.
                  <AccountBreak
                    label={t("assistant.accountBreak")}
                    detail={t("assistant.accountBreakHint", {
                      account: accountName(message.accountBreak.provider, message.accountBreak.accountId),
                    })}
                  />
                )}
                {message.contextReset && (
                  // Where `/clear` took effect: the engine started again from here.
                  <ContextBreak label={t("assistant.contextCleared")} />
                )}
                <ChatMessageBubble
                  message={message}
                  sessionId={session.sessionId}
                  actions={actions[i]}
                  codeTarget={project ? codeTarget : undefined}
                  context={message.role === "assistant" ? message.context : undefined}
                  turnChanges={turnParts[i]}
                  turnProjectId={projectId}
                  question={message.role === "assistant" ? session.messages[i - 1]?.content : undefined}
                  answeredLater={message.role === "user" ? (i === session.messages.length - 1 ? liveLater : laterMessages(session.messages[i + 1]?.content)) : 0}
                  emptyText={
                    message.role === "assistant" && isCompactCommand(session.messages[i - 1])
                      ? t("chat.compactedReply")
                      : undefined
                  }
                />
                {message.role === "assistant" &&
                  message.plan &&
                  !message.isError &&
                  i === session.messages.length - 1 &&
                  (message.guide || iteration.planIndex !== i) &&
                  !session.sending && (
                    <button
                      type="button"
                      onClick={() => runPlan(message.guide)}
                      className="flex items-center gap-1.5 rounded-lg border border-[var(--cf-border)] px-2 py-1 text-[12px] text-[var(--cf-text)] hover:border-[var(--cf-accent)] hover:text-[var(--cf-accent)]"
                    >
                      <Play size={11} />
                      {t(message.guide ? "assistant.mode.runGuide" : "assistant.runPlan")}
                    </button>
                  )}
                {queued && i === lastUser && (
                  <p className="flex items-center justify-end gap-1 text-[10.5px] text-[var(--cf-warning)]">
                    <Clock size={10} className="shrink-0" />
                    {queued.holder ? t("assistant.queuedBehind", { holder: queued.holder }) : t("assistant.queuedUnknown")}
                  </p>
                )}
              </div>
            );
          })}
          {session.sending && session.runId && !queued && (
            <>
              {/* The composer carries Stop; the card says what the engine is doing. */}
              <LiveTurn
                runId={session.runId}
                startedAt={session.runStartedAt}
                text={session.streamText}
                question={session.messages[session.messages.length - 1]?.content}
                onRetry={() => useChatStore.getState().retryTurn(conversationId)}
                onDraft={onDraft}
                codeTarget={project ? codeTarget : undefined}
                provider={provider}
              />
            </>
          )}
        </div>
        </ChatIterationContext.Provider>
      </div>
      {iteration.dialogs}

      <div className="relative shrink-0 border-t border-[var(--cf-border)] px-2.5 pb-2.5 pt-2">
        <JumpToLatest show={showJump} newBelow={newBelow} working={busy} onJump={() => toBottom(true)} />
        {textMenu.menu}
        {/* Not a wait any more: the repository is shared (see `ai_locks`). Said so the user knows
            two agents are in the same checkout — each is told about the other in its prompt. */}
        {holder && !session.sending && (
          <p className="mb-1.5 flex items-center gap-1.5 px-0.5 text-[11px] text-[var(--cf-text-muted)]" title={t("assistant.repoLeaseHint")}>
            <Users size={11} className="shrink-0" />
            <span className="min-w-0 truncate">{t("assistant.repoBusy", { holder })}</span>
          </p>
        )}
        {session.resetPending && !session.sending && (
          <p className="mb-1.5 flex items-center gap-1.5 px-0.5 text-[11px] text-[var(--cf-text-muted)]" title={t("assistant.contextClearedHint")}>
            <Eraser size={11} className="shrink-0" />
            <span className="min-w-0 truncate">{t("assistant.contextCleared")}</span>
          </p>
        )}
        {switchedFrom && !session.sending && !removedRepo && (
          <div className="mb-1.5">
            <SessionGuardSwitchNote
              provider={provider}
              model={model}
              heavy={switchedFrom}
              onRevert={() => {
                pickEngine(provider, switchedFrom, account ?? undefined);
                void useSessionGuardStore.getState().setSwitched(guardKey, null);
              }}
              onDismiss={() => void useSessionGuardStore.getState().setSwitched(guardKey, null)}
            />
          </div>
        )}
        {pause && !session.sending && !removedRepo && (
          <div className="mb-1.5">
            <ChatPauseBanner
              pause={pause}
              provider={provider}
              model={model}
              accountId={account ?? null}
              onContinue={() => void useChatStore.getState().continuePaused(projectId, conversationId)}
              onContinueWith={(lighter) => {
                const heavy = model;
                pickEngine(provider, lighter, account ?? undefined);
                if (heavy) void useSessionGuardStore.getState().setSwitched(guardKey, heavy);
                void useChatStore.getState().continuePaused(projectId, conversationId);
              }}
              onArm={(at) => useChatStore.getState().armPause(conversationId, at)}
              onDismiss={() => useChatStore.getState().dismissPause(conversationId)}
            />
          </div>
        )}
        {removedRepo ? (
          <RemovedRepoNotice />
        ) : (
          <>
            {iteration.strip}
            <PanelComposer
              surface="panel"
              tabKey={tabKey}
              conversationId={conversationId}
              workspaceId={workspaceId ?? null}
              projectId={projectId}
              boxRef={boxRef}
              provider={provider}
              model={model}
              account={account ?? null}
              sending={session.sending}
              runId={session.runId}
              onRestartTurn={() => useChatStore.getState().retryTurn(conversationId)}
              cancelling={cancelling}
              planMode={planMode}
              guideMode={guideMode}
              persisted={session.persisted}
              messages={session.messages}
              askLabel={t("assistant.askPlaceholder", { repo: repoName })}
              ghostPlace={`the repository "${repoName}"`}
              mention={mention}
              staged={staged}
              pinProjects={pinProjects}
              repos={shellRepos}
              editing={editing}
              queueKey={queueKey}
              ops={composerOps}
              onSent={() => {
                useAiPanelStore.getState().markChatStarted(tabKey);
                toBottom();
              }}
              onTogglePlan={cycleMode}
              onOpenTerminal={
                project ? () => void openTerminal(project.local_path).catch((error: unknown) => pushErrorToast(String(error))) : undefined
              }
            />
            <ComposerControls
              chat="repo"
              provider={provider}
              model={model}
              account={account ?? null}
              liveModel={session.model}
              chatActive={session.messages.length > 0}
              onPickEngine={pickEngine}
              effort={effort}
              effortSupported={effortSupported}
              onEffort={(level) => useChatStore.getState().setEffort(conversationId, level)}
              planMode={planMode}
              guideMode={guideMode}
              onMode={(mode) => useChatStore.getState().setMode(conversationId, mode)}
              permissions={permissions}
              onPermissions={(next) => useChatStore.getState().setPermissions(conversationId, next)}
              subagents={subagents}
              onSubagents={(next) => useChatStore.getState().setSubagents(conversationId, next)}
              iterate={iteration.iteratePicker}
              contextReading={contextReading}
            />
          </>
        )}
      </div>
      {applyRequest && project && (
        <Suspense fallback={null}>
          <ApplyCodeModal request={applyRequest} repoPath={project.local_path} />
        </Suspense>
      )}
    </div>
  );
}

/** The line drawn above the first question after `/clear`: the engine started again from here. */
function ContextBreak({ label }: { label: string }) {
  return (
    <div role="separator" aria-label={label} className="flex items-center gap-2 pt-1.5">
      <div className="h-px flex-1 bg-[var(--cf-border)]" />
      <span className="flex min-w-0 items-center gap-1 text-[10.5px] font-medium text-[var(--cf-text-muted)]">
        <Eraser size={10} className="shrink-0" />
        <span className="truncate">{label}</span>
      </span>
      <div className="h-px flex-1 bg-[var(--cf-border)]" />
    </div>
  );
}

/** The line drawn above the first question another account answered — see `turnsToMessages`. */
function AccountBreak({ label, detail }: { label: string; detail: string }) {
  return (
    <div role="separator" aria-label={`${label}. ${detail}`} title={detail} className="flex items-center gap-2 pt-1.5">
      <div className="h-px flex-1 bg-[color-mix(in_oklab,var(--cf-warning)_40%,transparent)]" />
      <span className="flex min-w-0 items-center gap-1 text-[10.5px] font-medium text-[var(--cf-warning)]">
        <UsersRound size={10} className="shrink-0" />
        <span className="truncate">{label}</span>
      </span>
      <div className="h-px flex-1 bg-[color-mix(in_oklab,var(--cf-warning)_40%,transparent)]" />
    </div>
  );
}

/** Where the composer was, in a chat of a repository removed from CodeFlow: what happened, and the
 *  two ways on — add the folder back, which brings its chats back to it, or delete the chat. */
function RemovedRepoNotice() {
  const t = useT();
  return (
    <div role="status" className="flex items-start gap-2 rounded-xl border border-dashed border-[var(--cf-border-strong)] bg-[var(--cf-sunken)] px-3 py-2.5">
      <FolderX size={14} className="mt-[2px] shrink-0 text-[var(--cf-text-muted)]" aria-hidden />
      <div className="min-w-0 text-[12px] leading-snug">
        <p className="text-[var(--cf-text)]">{t("assistant.removedRepoChat")}</p>
        <p className="mt-0.5 text-[var(--cf-text-muted)]">{t("assistant.removedRepoChatHint")}</p>
      </div>
    </div>
  );
}
