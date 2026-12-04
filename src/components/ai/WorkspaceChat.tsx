import { Fragment, Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { flattenSteers } from "../../lib/chatSteer";
import { answerableIndex, replyAfter } from "../../lib/chatQuestions";
import { AlertCircle, ArrowDown, ArrowUp, Download, Eraser, FolderGit2, History, Link2, ListChecks, ListPlus, Loader2, Pencil, Play, RotateCcw, Search, Square, Trash2, UsersRound } from "lucide-react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { AiRunLog } from "./AiRunLog";
import { ChatModelPicker } from "./ChatModelPicker";
import { useDismiss } from "./docParts";
import { AttachmentBar } from "../chat/AttachmentBar";
import { AnswerLengthPicker } from "../chat/AnswerLengthPicker";
import { PermissionsPicker } from "../chat/PermissionsPicker";
import { CavemanChip } from "../chat/CavemanChip";
import { ChatFindBar, useChatFind } from "../chat/ChatFind";
import { ChatArtifactsMenu } from "../chat/ArtifactCards";
import { ContextMeter, type ContextReading } from "../chat/ContextMeter";
import { SkillChip } from "../chat/ChatComposer";
import { CommandMenu, appCommandFor, type ChatAppCommand } from "../chat/CommandMenu";
import { exportChatConversation, exportMenuItems } from "../chat/exportChat";
import { ComposerPlusMenu } from "../chat/ComposerPlusMenu";
import { SelectionActions } from "../chat/SelectionActions";
import { appendQuote, passageForNewChat } from "../../lib/quoteSelection";
import { McpMenu } from "../chat/McpMenu";
import { MentionMenu, useMentions } from "../chat/MentionMenu";
import { GhostOverlay, useComposerGhost } from "../chat/useComposerGhost";
import { ContextMenu } from "../common/ContextMenu";
import { EffortPicker } from "../chat/EffortPicker";
import { useScrollFade } from "../chat/useScrollFade";
import { ChatMessageBubble, dayDivider, type ChatBubbleActions, type CodeBlockTarget } from "../chat/ChatMessageBubble";
import { insertCodeAtCaret, useApplyCodeStore } from "../../lib/codeToEditor";
import { QueuedMessages, type ComposerQueue } from "../chat/QueuedMessages";
import { HdpTaskBanner } from "./HdpTaskBanner";
import { popoverClass } from "../common/recipes";
import { useTextMenu } from "../common/TextMenu";
import { DictationBar, DictationMic, useDictatingHere } from "../dictation/DictationControls";
import { FOCUS_CHAT_EVENT, SEND_CHAT_EVENT, openWorkspaceChat, startPanelChatWith, takePendingSend } from "../../lib/aiPanelNav";
import { resolveAccount } from "../../lib/aiAccounts";
import { providerCapabilities, providerDisplayLabel } from "../../lib/aiProviders";
import { estimateTokens } from "../../lib/contextWindow";
import { useAutosizeTextarea } from "../../lib/useAutosizeTextarea";
import { useEffortSupported } from "../../lib/useEffortSupport";
import { isImagePath, useImageDrop } from "../../lib/useImageDrop";
import { useModelReadsImages } from "../../lib/useModelReadsImages";
import { workspaceChatSnapshot, type ChatAttachment, type ContextReset, type SkillPick, type WorkspaceChatSnapshot } from "../../lib/tauri/chatCommands";
import { repoRows, reposReady, type RepoRow } from "../../lib/wsChatRepos";
import { turnNotes } from "../../lib/wsChatTurnNotes";
import { useAiPanelStore } from "../../state/aiPanelStore";
import { useAiProviderStore, useTaskProvider } from "../../state/aiProviderStore";
import { useAiAccountsStore } from "../../state/aiAccountsStore";
import { useAiRunStore } from "../../state/aiRunStore";
import { useChainStore } from "../../state/chainStore";
import { useChatQueue, useChatQueueHold } from "../../state/chatQueueStore";
import { cancelQuotaResume, resumeQuotaNow, useQuotaResumeAt } from "../../state/quotaResumeStore";
import { confirmAction } from "../../state/confirmStore";
import { useConversationStore } from "../../state/conversationStore";
import { usePreferencesStore } from "../../state/preferencesStore";
import { registerDictationSend } from "../../state/dictationStore";
import { useLanguageStore, useT } from "../../state/languageStore";
import { pushErrorToast, useToastStore } from "../../state/toastStore";
import { EMPTY_WS_CHAT, EMPTY_WS_LIST, pinWsChat, useWorkspaceChatStore, wsChatQueueKey, type WsChatMessage } from "../../state/workspaceChatStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { ChatLineageButtons, SubchatRow, startSubchat } from "./ChatLineage";
import { LiveOtherTurn, OtherTurn, SharedChatBar, SharedChatMenu } from "./SharedChat";
import { useLiveStore } from "../../state/liveStore";
import { interleave } from "../../lib/sharedChat";
import { othersOf, useSharedChatStore } from "../../state/sharedChatStore";

const STICK_PX = 48;
const MAX_COMPOSER_HEIGHT = 180;
const PENDING_SHELL = { role: "assistant" as const, content: "" };
const NO_FILES: ChatAttachment[] = [];
const NO_PROJECTS: { name: string; local_path: string; id: string }[] = [];

const ApplyCodeModal = lazy(() => import("./ApplyCodeModal").then((m) => ({ default: m.ApplyCodeModal })));

/**
 * A chat with every repository of the workspace, in its own tab of the assistant — beside, not
 * instead of, the repository chat. It runs in a folder of its own with each repository in reach,
 * and every question carries the repositories as they are (path, branch, and the specification or
 * harness folders the user keeps in them — `src-tauri/src/workspace_chat.rs`). Opened from a chain
 * in Tareas, it also carries that chain's brief, to carry it on.
 *
 * The composer is the repository chat's: engine, thinking level, queue, Stop, dictation, images.
 */
export function WorkspaceChat({
  tabKey,
  workspaceId,
  conversationId,
  fresh,
  focusChainId,
  active,
}: {
  tabKey: string;
  workspaceId: string;
  conversationId: string;
  fresh: boolean;
  focusChainId: string | null;
  active: boolean;
}) {
  const t = useT();
  const locale = useLanguageStore((s) => s.language) === "es" ? "es-ES" : "en-US";
  const session = useWorkspaceChatStore((s) => s.byConversation[conversationId]) ?? EMPTY_WS_CHAT;
  const draft = useAiPanelStore((s) => s.drafts[tabKey] ?? "");
  const setDraft = (text: string) => useAiPanelStore.getState().setDraft(tabKey, text);
  /** The composer focused with the caret at the end, once the draft just set has rendered. */
  const focusComposerSoon = () =>
    requestAnimationFrame(() => {
      const box = boxRef.current;
      if (!box) return;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    });
  const cancelling = useAiRunStore((s) => (session.runId ? (s.cancelling[session.runId] ?? false) : false));
  const projects = useWorkspaceStore((s) => s.projectsByWorkspace[workspaceId] ?? NO_PROJECTS);
  const repoCount = projects.length;
  const activeProjectId = useWorkspaceStore((s) => s.activeProjectId);

  // The session is on screen: the store's memory cap leaves it alone.
  useEffect(() => pinWsChat(conversationId), [conversationId]);
  useEffect(() => {
    const store = useWorkspaceChatStore.getState();
    store.prepare(conversationId, workspaceId, { focusChainId, fresh });
    if (!fresh) void store.ensureLoaded(conversationId, workspaceId);
  }, [conversationId, workspaceId, fresh, focusChainId]);
  const retryLoad = () => void useWorkspaceChatStore.getState().ensureLoaded(conversationId, workspaceId);
  const loadFailed = !!session.loadError && !session.loaded;
  const loading = !fresh && !session.loaded && !session.loadError;

  // A question refused before it ran comes back to the box.
  useEffect(() => {
    if (session.restored === null) return;
    const text = useWorkspaceChatStore.getState().takeRestored(conversationId);
    if (text) setDraft(draft ? `${text}\n${draft}` : text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.restored, conversationId]);

  // ── What the next turn is told about the workspace ───────────────────────────────────────
  const [snapshot, setSnapshot] = useState<WorkspaceChatSnapshot | null>(null);
  const focus = session.focusChainId || focusChainId || "";
  // A repository added or removed changes what the next turn is told: read it again.
  const projectsKey = projects.map((p) => `${p.id}:${p.local_path}`).join("|");
  useEffect(() => {
    if (!active || session.sending) return;
    let live = true;
    void workspaceChatSnapshot(workspaceId).then(
      (next) => live && setSnapshot(next),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [active, session.sending, workspaceId, projectsKey]);
  const rows = useMemo(() => repoRows(projects, snapshot?.repos), [projects, snapshot?.repos]);
  const scope = useWorkspaceChatStore((s) => s.scopeRepos[conversationId] ?? null);
  // A shared chat (`SharedChat.tsx`): the other people's turns, slotted between this machine's own.
  const sharedView = useSharedChatStore((s) => s.byChat[conversationId]);
  const sharedThread = useSharedChatStore((s) => (sharedView ? s.live[sharedView.session.id]?.thread : undefined));
  // Others' answers still being written, streamed over the live channel; a minute without news is a
  // turn whose end was missed (the thread will have it), not one still going.
  const liveTurnsRaw = useLiveStore((s) => (sharedView ? s.sessions[sharedView.session.id]?.turns : undefined));
  const liveTurns = useMemo(
    () => Object.entries(liveTurnsRaw ?? {}).filter(([, turn]) => turn.text && Date.now() - turn.at < 60_000),
    [liveTurnsRaw],
  );
  const transcript = useMemo(
    () => interleave(session.messages, sharedView && sharedThread ? othersOf(sharedThread, sharedView.session.personId) : []),
    [session.messages, sharedView, sharedThread],
  );
  const focusChain = useChainStore((s) => (focus ? (s.chains.find((c) => c.id === focus) ?? null) : null));

  // ── Engine, level and role ─────────────────────────────────────────────────────────────────
  const routedProvider = useTaskProvider("chat");
  const routedModel = useAiProviderStore((s) => s.taskModels.chat ?? s.model);
  const accounts = useAiAccountsStore((s) => s.accounts);
  const taskPins = useAiAccountsStore((s) => s.taskPins);
  const workspaceDefaults = useAiAccountsStore((s) => s.workspaceDefaults);
  const providerDefaults = useAiAccountsStore((s) => s.providerDefaults);
  // The conversation's engine, else the routing.
  const provider = session.provider || routedProvider;
  const model = session.provider ? session.model : routedModel;
  const account =
    session.accountId ??
    resolveAccount({ accounts, taskPins, workspaceDefaults, providerDefaults }, provider, "chat", workspaceId);
  const effortSupported = useEffortSupported(provider, model);
  const pickEngine = (nextProvider: string, nextModel: string, nextAccount?: string) =>
    void useWorkspaceChatStore.getState().setEngine(conversationId, nextProvider, nextModel, nextAccount ?? null);

  // ── Scrolling ──────────────────────────────────────────────────────────────────────────────
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
    setShowJump(!atBottom.current);
  };
  const toBottom = (smooth = false) => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    atBottom.current = true;
    setShowJump(false);
  };
  useLayoutEffect(() => {
    if (active) toBottom();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, active]);
  useLayoutEffect(() => {
    if (atBottom.current) toBottom();
    else setShowJump(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.messages.length, session.streamText.length, session.sending]);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (atBottom.current && el.clientHeight > 0) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  // ── Composer ───────────────────────────────────────────────────────────────────────────────
  const boxRef = useRef<HTMLTextAreaElement>(null);
  useAutosizeTextarea(boxRef, draft, MAX_COMPOSER_HEIGHT);
  /** Where the caret is in the box — what the `@` menu reads the mention being typed from. */
  const [caret, setCaret] = useState(0);
  const mentionRepos = useMemo(() => projects.map((p) => ({ name: p.name, path: p.local_path })), [projects]);
  const mentions = useMentions({
    repos: mentionRepos,
    workspaceId,
    text: draft,
    caret,
    onInsert: (next) => {
      setDraft(next.text);
      setCaret(next.caret);
      requestAnimationFrame(() => {
        boxRef.current?.focus();
        boxRef.current?.setSelectionRange(next.caret, next.caret);
      });
    },
  });
  /** The skill staged for the next question — dropped when the engine changes, as in the repository chat. */
  const [skill, setSkill] = useState<SkillPick | null>(null);
  useEffect(() => {
    setSkill(null);
  }, [provider]);
  const cavemanLevels = useWorkspaceChatStore((s) => s.cavemanLevels);
  const [exportMenu, setExportMenu] = useState<{ x: number; y: number } | null>(null);
  const canExport = session.persisted && session.messages.length > 0;
  const runAppCommand = (command: ChatAppCommand, args = "") => {
    if (command === "caveman") {
      // The backend decides what a word means; an unknown one is said out loud, never rounded.
      void useWorkspaceChatStore
        .getState()
        .applyCaveman(conversationId, args)
        .then((applied) => {
          if (applied) return;
          const known = useWorkspaceChatStore.getState().cavemanLevels;
          pushErrorToast(t("chat.cavemanUnknown", { level: args.trim(), levels: known.join(", ") }));
        });
    } else if (command === "new") {
      openWorkspaceChat(workspaceId);
    } else if (command === "clear") {
      void useWorkspaceChatStore.getState().clearContext(conversationId);
    } else if (command === "compact") {
      void useWorkspaceChatStore.getState().compact(conversationId, args);
    } else if (command === "continue") {
      void useWorkspaceChatStore.getState().continueInNewThread(conversationId, args);
    } else if (command === "branch") {
      // A copy of the whole thread so far, as «Ramificar desde aquí» on its last answer.
      const last = session.messages[session.messages.length - 1];
      if (last && session.persisted) void useWorkspaceChatStore.getState().branchAt(conversationId, last.turn);
    } else if (command === "export" && canExport) {
      const rect = boxRef.current?.getBoundingClientRect();
      setExportMenu({ x: rect ? rect.left + 8 : 16, y: rect ? rect.top - 8 : 16 });
    }
  };
  const submit = () => {
    const text = draft.trim();
    if (!text) return;
    const command = appCommandFor(text, "workspace");
    if (command) {
      useWorkspaceChatStore.getState().cancelEdit(conversationId);
      setDraft("");
      runAppCommand(command.id, command.args);
      return;
    }
    if (useWorkspaceChatStore.getState().editing[conversationId]) {
      // The box keeps its text until the thread was cut (the user may decline, or the cut be refused).
      void useWorkspaceChatStore
        .getState()
        .submitEdit(conversationId, text, { skill })
        .then((sent) => {
          if (!sent) return;
          setDraft("");
          setSkill(null);
          useAiPanelStore.getState().markChatStarted(tabKey);
          toBottom();
        });
      return;
    }
    useWorkspaceChatStore.getState().submit(conversationId, text, { skill });
    setDraft("");
    setSkill(null);
    useAiPanelStore.getState().markChatStarted(tabKey);
    toBottom();
  };
  /**
   * An option picked on the question card at the end of an answer, sent as the next message.
   *
   * The card is drawn by the bubble either way; without this it drew its options disabled, so a
   * turn that ended by asking something offered three buttons that did nothing and the only way
   * through was to retype the answer (user report, 2026-10-19: "tampoco me deja hacer clic sobre
   * eso para responder"). The repository chat has had this since the card existed — this is the
   * same wiring for the workspace one.
   */
  const answerQuestion = (text: string) => {
    useWorkspaceChatStore.getState().submit(conversationId, text, { files: [] });
    useAiPanelStore.getState().markChatStarted(tabKey);
    toBottom();
  };

  /** «Ejecutar el plan»: plan mode off, and the go-ahead as the next question. */
  const runPlan = () => {
    useWorkspaceChatStore.getState().setPlan(conversationId, false);
    useWorkspaceChatStore.getState().submit(conversationId, t("assistant.runPlanMessage"), { files: [] });
    useAiPanelStore.getState().markChatStarted(tabKey);
    toBottom();
  };
  // ── Context ───────────────────────────────────────────────────────────────────────────────
  // The same gauge the repository chat carries, on the same two sources: the engine's own figure
  // when it reports one (Claude), and an estimate over the turns since the last `/clear` when it
  // does not. A chat that spans several repositories fills a window faster than one that does not,
  // so this is if anything the one that needed it more.
  const windowByModel = useConversationStore((s) => s.windowByModel);
  const compacting = useWorkspaceChatStore((s) => s.compacting[conversationId] ?? false);
  const meterModel = session.model || model;
  useEffect(() => {
    if (meterModel) useConversationStore.getState().ensureContextWindow(meterModel);
  }, [meterModel]);
  const wasSending = useRef(session.sending);
  useEffect(() => {
    if (wasSending.current && !session.sending && meterModel) useConversationStore.getState().ensureContextWindow(meterModel, true);
    wasSending.current = session.sending;
  }, [session.sending, meterModel]);
  // The row as last listed: what a compaction left on it (the summary, and the turn it covers to).
  // `compact` and every answer re-list the workspace's chats, so this follows both.
  const listedRow = useWorkspaceChatStore((s) => s.listByWorkspace[workspaceId]?.find((c) => c.id === conversationId));
  const compactedThrough = listedRow?.compactedThroughTurn ?? null;
  const compactedSummary = listedRow?.compactedSummary ?? "";
  const autoCompactEnabled = usePreferencesStore((s) => s.chatAutoCompactEnabled);
  const contextReading = useMemo<ContextReading | undefined>(() => {
    if (session.messages.length === 0) return undefined;
    // The turns since the last reset (a `/clear`, or a change of account): what a fresh engine
    // session is told again. A reset still waiting for its question leaves nothing to count, and
    // what the engine measured described the context before it.
    const startsAt = session.contextResets.reduce((at, reset) => Math.max(at, reset.turn), -1);
    const lastTurn = session.messages[session.messages.length - 1]?.turn ?? -1;
    const waiting = startsAt > lastTurn;
    // On a compacted thread the turns the summary stands for are not sent again: the summary is,
    // in their place — counting them reported a context the compaction had already got rid of.
    const summarised = compactedThrough !== null && compactedThrough >= startsAt;
    const counted = [
      summarised ? compactedSummary : "",
      ...session.messages.filter((m) => m.turn >= startsAt && (!summarised || m.turn > compactedThrough)).map((m) => m.content),
    ]
      .filter(Boolean)
      .join("\n\n");
    const window = meterModel ? (windowByModel[meterModel] ?? null) : null;
    const resumes = providerCapabilities(session.provider || provider).resumesSessions && Boolean(session.engineSessionId) && !waiting;
    const measured = waiting ? null : session.contextTokens;
    const estimated = estimateTokens(counted);
    return {
      // An earlier turn's figure is a floor once the thread has talked on: see `ChatView`.
      tokens: measured === null ? estimated : session.contextStale ? Math.max(measured, estimated) : measured,
      measured: measured !== null,
      // A measurement from an earlier turn is drawn as an approximation rather than as a fact.
      stale: waiting ? false : session.contextStale,
      conversationTokens: estimated,
      window,
      resumes,
      // `chat_send` compacts a workspace chat on its own as it does the Chat app's — see `ChatView`.
      compactedTurns: compactedThrough === null ? 0 : compactedThrough + 1,
      autoCompacts: autoCompactEnabled && (!resumes || window !== null),
      summary: summarised ? compactedSummary : "",
      compacting,
      // The app's own compaction, which works on any engine, and not the word `/compact` sent as a
      // question — this chat replays its prefix rather than resuming a CLI session, so that word
      // reached the model and was answered as the question it looked like.
      onCompact: session.persisted ? () => void useWorkspaceChatStore.getState().compact(conversationId) : undefined,
      onUncompact: () => void useWorkspaceChatStore.getState().uncompact(conversationId),
    };
  }, [session.messages, session.contextResets, session.contextTokens, session.contextStale, session.engineSessionId, session.provider, session.persisted, provider, meterModel, windowByModel, conversationId, compacting, compactedThrough, compactedSummary, autoCompactEnabled]);

  /** The `/` menu is open while the draft is one token that begins with a slash. */
  const slash = draft.startsWith("/") && !draft.includes("\n") ? draft.slice(1).toLowerCase() : null;
  // Escape hides the `/` menu for the draft it was pressed on; typing brings it back.
  const [slashDismissed, setSlashDismissed] = useState<string | null>(null);
  const menuOpen = slash !== null && !slash.includes(" ") && slashDismissed !== draft;
  /** The open `/` menu's key handler — arrows, Enter / Tab, Escape — called before the box's own. */
  const slashKeys = useRef<((e: ReactKeyboardEvent) => boolean) | null>(null);

  // ── Code blocks → editor ──────────────────────────────────────────────────────────────────
  // A workspace chat spans repositories; the editor has one in front. A block goes to that one, when
  // it is a repository of this workspace — the same «insert at caret» and «apply to file» the
  // repository chat offers. With none of them open, the buttons are not drawn.
  const codeProject = projects.find((p) => p.id === activeProjectId) ?? null;
  const codeTarget = useMemo<CodeBlockTarget | undefined>(
    () =>
      codeProject
        ? {
            insert: (code) => insertCodeAtCaret(codeProject.id, code),
            apply: (code, path) => useApplyCodeStore.getState().open({ tabKey, projectId: codeProject.id, code, path }),
            projectId: codeProject.id,
          }
        : undefined,
    [codeProject, tabKey],
  );
  const applyRequest = useApplyCodeStore((s) => (s.request?.tabKey === tabKey ? s.request : null));

  /** Bumped after «Deshacer el turno», so each repository's review re-reads what is on disk now. */
  const rootRef = useRef<HTMLDivElement>(null);
  const find = useChatFind({ rootRef, contentRef, scrollRef });
  useScrollFade(scrollRef, contentRef);
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => registerDictationSend(boxRef.current, () => submitRef.current()));
  // `askInWorkspaceChat` put text in this tab's draft: the box takes focus, the caret at the end —
  // or, asked to send, the draft goes as it stands. The repository chat's wiring, for this tab.
  useEffect(() => {
    const onFocus = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== tabKey) return;
      const box = boxRef.current;
      if (!box) return;
      box.focus();
      const end = box.value.length;
      box.setSelectionRange(end, end);
    };
    const onSend = (event: Event) => {
      if ((event as CustomEvent<string>).detail === tabKey && takePendingSend(tabKey)) submitRef.current();
    };
    // Opened for it, and mounted after the event went out.
    if (takePendingSend(tabKey)) requestAnimationFrame(() => submitRef.current());
    window.addEventListener(FOCUS_CHAT_EVENT, onFocus);
    window.addEventListener(SEND_CHAT_EVENT, onSend);
    return () => {
      window.removeEventListener(FOCUS_CHAT_EVENT, onFocus);
      window.removeEventListener(SEND_CHAT_EVENT, onSend);
    };
  }, [tabKey]);
  const dictating = useDictatingHere(boxRef);
  const textMenu = useTextMenu();

  // ── Attachments ───────────────────────────────────────────────────────────────────────────
  // The repository chat's rule: any file, picked, pasted or dropped onto the composer, copied under
  // this conversation's folder and named to the engine with the next question, which reads it with
  // its own file-reading tool. `readsImages` says what the chip may promise about an image, not
  // whether attaching is offered.
  const readsImages = useModelReadsImages(provider, model);
  const staged = useWorkspaceChatStore((s) => s.attachments[conversationId]) ?? NO_FILES;
  const attachPaths = async (paths: string[]) => {
    for (const path of paths) await useWorkspaceChatStore.getState().attachFilePath(conversationId, path);
    boxRef.current?.focus();
  };
  const attachFiles = async () => {
    const picked = await openDialog({ multiple: true });
    await attachPaths(typeof picked === "string" ? [picked] : Array.isArray(picked) ? picked : []);
  };
  const onPaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const item = Array.from(event.clipboardData.items).find((entry) => entry.type.startsWith("image/"));
    const file = item?.getAsFile();
    if (!file) return;
    event.preventDefault();
    if (!readsImages) {
      pushErrorToast(t("assistant.imagesUnsupported"));
      return;
    }
    const extension = (file.type.split("/")[1] ?? "png").replace(/[^a-z0-9]/gi, "") || "png";
    void file.arrayBuffer().then((buffer) =>
      useWorkspaceChatStore.getState().attachFileBytes(conversationId, `${t("chat.pastedName")}.${extension}`, new Uint8Array(buffer)),
    );
  };
  const composerRef = useRef<HTMLDivElement>(null);
  const dropOver = useImageDrop(
    composerRef,
    (paths) => {
      // An image dropped on an engine that cannot look at one is kept, not refused: the file is
      // still there to be read, and the notice says what will happen to it rather than pretending
      // the drop failed.
      if (!readsImages && paths.some(isImagePath)) {
        useToastStore.getState().pushToast(t("chat.attachImageBlind", { provider: providerDisplayLabel(provider, t) }), "info");
      }
      void attachPaths(paths);
    },
    () => true,
  );

  // ── Turn actions ──────────────────────────────────────────────────────────────────────────
  /** «Editar y reenviar»: the question whose text is in the box. Sending it replaces the thread from
   *  that question on (`workspaceChatStore.submitEdit`), as the repository chat's «Editar» does. */
  const editing = useWorkspaceChatStore((s) => s.editing[conversationId]) ?? null;
  useEffect(() => {
    if (!draft.trim()) useWorkspaceChatStore.getState().cancelEdit(conversationId);
  }, [draft, conversationId]);
  /** The handlers the bubbles' actions call, read through a ref so the actions can be memoised on
   *  the transcript: `ChatMessageBubble` compares its props by reference, and a fresh object per
   *  render would re-draw every turn on every streamed token of the one being written. */
  const handlers = useRef({ setDraft, pickEngine, answerQuestion, provider });
  handlers.current = { setDraft, pickEngine, answerQuestion, provider };
  const actionsByMessage = useMemo(
    () => {
      // The answer whose questions are still open — past a `/compact`, which answers nothing.
      const answerable = answerableIndex(session.messages);
      return session.messages.map((message, index): ChatBubbleActions | undefined => {
        const canAct = !session.sending;
        const question = session.messages[index - 1];
        // Ask the same question again — on a failed turn this is the retry.
        const askAgain =
          canAct && message.role === "assistant" && question?.role === "user"
            ? () => {
                // The question with the files it was asked with — not whatever is staged now.
                useWorkspaceChatStore.getState().submit(conversationId, flattenSteers(question.content), {
                  // Live chips are the staged copies themselves (with an id); a reloaded one names a
                  // file only, and is not resent.
                  files: (question.attachments ?? []).filter((file): file is ChatAttachment => "id" in file),
                });
                useAiPanelStore.getState().markChatStarted(tabKey);
                toBottom();
              }
            : undefined;
        if (message.isError) {
          return { onPickModel: (next) => handlers.current.pickEngine(handlers.current.provider, next), onRegenerate: askAgain };
        }
        if (message.role === "user") {
          return canAct
            ? {
                onEdit: () => {
                  handlers.current.setDraft(flattenSteers(message.content));
                  useWorkspaceChatStore.getState().beginEdit(conversationId, index);
                  requestAnimationFrame(() => boxRef.current?.focus());
                },
              }
            : undefined;
        }
        return {
          onRegenerate: askAgain,
          onBranch:
            canAct && session.persisted && !message.isCancelled
              ? () => void useWorkspaceChatStore.getState().branchAt(conversationId, message.turn)
              : undefined,
          // Only the last answer (a `/compact` after it does not count), and only while nothing is
          // running: an option clicked on an older card would be answering a question the
          // conversation moved past.
          onAnswer: index === answerable && canAct ? (text: string) => handlers.current.answerQuestion(text) : undefined,
          answeredWith: replyAfter(session.messages, index),
        };
      });
    },
    // `toBottom` only touches refs and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session.messages, session.sending, conversationId, tabKey],
  );
  const lastTurn = session.messages[session.messages.length - 1]?.turn ?? -1;
  /** Resets whose question has not been asked yet: drawn at the end. */
  const waitingResets = useMemo(() => session.contextResets.filter((reset) => reset.turn > lastTurn), [session.contextResets, lastTurn]);

  const queueKey = wsChatQueueKey(conversationId);
  const queuedMessages = useChatQueue(queueKey);
  const queueHeld = useChatQueueHold(queueKey);
  const autoResumeAt = useQuotaResumeAt(queueKey);
  const queue = useMemo<ComposerQueue>(
    () => ({
      items: queuedMessages,
      held: queueHeld,
      busy: session.sending,
      onRemove: (id) => useWorkspaceChatStore.getState().discardQueued(conversationId, id),
      onEdit: (id) => {
        const item = useWorkspaceChatStore.getState().editQueued(conversationId, id);
        if (!item) return null;
        const current = useAiPanelStore.getState().drafts[tabKey] ?? "";
        useAiPanelStore.getState().setDraft(tabKey, current.trim() ? `${item.text}\n${current}` : item.text);
        boxRef.current?.focus();
        return item;
      },
      onResume: () => {
        const retriedFailedTurn = resumeQuotaNow(queueKey);
        if (retriedFailedTurn) return;
        useWorkspaceChatStore.getState().resumeQueue(conversationId);
      },
      onDiscardAll: () => useWorkspaceChatStore.getState().discardAllQueued(conversationId),
      autoResumeAt,
      onCancelAutoResume: () => cancelQuotaResume(queueKey),
    }),
    [queuedMessages, queueHeld, session.sending, conversationId, tabKey, queueKey, autoResumeAt],
  );

  const workspaceName = useWorkspaceStore((s) => s.workspaces.find((w) => w.id === workspaceId)?.name ?? "");
  /** Ghost text from the local completion model, when it is on — see `useComposerGhost`. */
  const lastAnswer = useMemo(() => [...session.messages].reverse().find((m) => m.role === "assistant")?.content ?? null, [session.messages]);
  const completion = useComposerGhost({
    boxRef,
    text: draft,
    setText: setDraft,
    context: { place: `the workspace "${workspaceName}" and its repositories ${projects.map((p) => p.name).join(", ")}`, lastAnswer },
    suppressed: menuOpen || mentions.open,
  });
  const lineage = useMemo(
    () => ({ surface: "ws" as const, scopeId: workspaceId, workspaceId, conversationId }),
    [workspaceId, conversationId],
  );

  // Announced politely to a screen reader, as in the repository chat: that a reply is coming and
  // that it is in — never the streamed text, which would be read out token by token.
  const [liveStatus, setLiveStatus] = useState("");
  const announced = useRef(session.sending);
  useEffect(() => {
    if (announced.current === session.sending) return;
    announced.current = session.sending;
    setLiveStatus(session.sending ? t("assistant.liveResponding") : t("assistant.liveReady"));
  }, [session.sending, t]);

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col">
      <ChatFindBar find={find} />
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {liveStatus}
      </div>
      {/* Outside the scroller on purpose: this strip says which repositories the chat can see, and
          carries find, export, history and "new chat". Inside it, it was the first thing to scroll
          away — so a conversation long enough to be worth searching was exactly the one whose
          search button had gone. */}
      {/* A size container: on a narrow panel the plan badge, the artifacts chip and «Compartir» keep
          their icon and drop their words (`@[30rem]`/`@[36rem]` below and in those components)
          rather than overflowing into each other. */}
      <div className="@container flex shrink-0 items-center gap-1.5 border-b border-[var(--cf-border)] px-3 py-1.5 text-[11px] text-[var(--cf-text-muted)]">
        <ReposChip
          rows={rows}
          total={snapshot?.repoCount ?? repoCount}
          scope={scope}
          onScope={(ids) => useWorkspaceChatStore.getState().setScope(conversationId, ids)}
        />
        {focusChain && (
          <span className="inline-flex min-w-0 items-center gap-1 truncate" title={t("assistant.wsChatFocusHint")}>
            <Link2 size={10} className="shrink-0" />
            <span className="truncate">{focusChain.title}</span>
          </span>
        )}
        {session.plan && (
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[color-mix(in_oklab,var(--cf-accent)_13%,transparent)] px-1.5 py-[3px] text-[10.5px] font-semibold text-[var(--cf-accent)] @[36rem]:py-px"
            title={t("assistant.planModeHint")}
          >
            <ListChecks size={9} className="shrink-0" />
            <span className="sr-only @[36rem]:not-sr-only">{t("assistant.planModeBadge")}</span>
          </span>
        )}
        <span className="ml-auto" />
        <ChatArtifactsMenu workspaceId={workspaceId} conversationId={conversationId} />
        <SharedChatMenu workspaceId={workspaceId} chatId={conversationId} title={session.title} persisted={session.persisted && session.messages.length > 0} />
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
        {canExport && (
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
        <HistoryMenu workspaceId={workspaceId} current={conversationId} />
        {/* No «new workspace chat» button: the subchat button beside it and the tab strip's «+»
            already start one (user ask, 2026-11-23). */}
        <ChatLineageButtons
          scope={lineage}
          title={session.title}
          busy={session.sending || queuedMessages.length > 0}
        />
      </div>
      <SharedChatBar chatId={conversationId} />
      <SubchatRow scope={lineage} />
      {/* Select a passage of an answer: quote it here or take it to a subchat — the chat workspace's
          bar, the same rules (user request, 2026-11-18). The quote goes into the composer; nothing
          is sent. */}
      <SelectionActions
        scope={scrollRef}
        onQuoteReply={(passage) => {
          setDraft(appendQuote(draft, passage));
          focusComposerSoon();
        }}
        // No «Explicar / Mejorar / Acortar» here: the chat app keeps them, the panel's chats do not
        // (user ask, 2026-12-01) — quoting and the subchat are what a passage is for beside the code.
        // A subchat of this one, not a stranger: the passage came from here, and the subchat row
        // keeps the way back (user ask, 2026-11-23). Without a workspace to file the link under,
        // a plain new chat.
        onQuoteNewChat={(passage) => {
          const text = passageForNewChat(passage);
          void startSubchat(lineage, text).then((made) => made || startPanelChatWith({ workspaceId }, text));
        }}
        newChatLabel={t("chat.quoteSubchat")}
      />
      <div ref={scrollRef} onScroll={onScroll} tabIndex={-1} onContextMenu={textMenu.onText} className="cf-paper-scroll cf-scroll-fade relative min-h-0 flex-1 overflow-auto px-3 pb-3 pt-2.5 outline-none">
        {exportMenu && (
          <ContextMenu
            x={exportMenu.x}
            y={exportMenu.y}
            items={exportMenuItems(
              (format, traces) => void exportChatConversation(conversationId, format, traces, session.title || workspaceName),
            )}
            onClose={() => setExportMenu(null)}
          />
        )}

        <div ref={contentRef} className="space-y-2.5 wrap-anywhere [&>[data-turn=question]:not(:first-child)]:mt-6">
          {loading && (
            <p role="status" className="flex items-center justify-center gap-1.5 pt-10 text-[12px] text-[var(--cf-text-muted)]">
              <Loader2 size={13} className="animate-spin" />
              {t("assistant.wsChatLoading")}
            </p>
          )}
          {loadFailed && (
            <div role="alert" className="mx-auto mt-10 flex max-w-[320px] flex-col items-center gap-2 text-center">
              <AlertCircle size={18} className="text-[var(--cf-danger)]" />
              <p className="text-[12.5px] text-[var(--cf-text)]">{t("assistant.wsChatLoadFailed")}</p>
              <p className="max-h-16 overflow-hidden text-[11px] text-[var(--cf-text-muted)]">{session.loadError}</p>
              <button
                type="button"
                onClick={retryLoad}
                className="flex items-center gap-1.5 rounded-lg border border-[var(--cf-border)] px-2.5 py-1 text-[12px] text-[var(--cf-text)] hover:border-[var(--cf-accent)] hover:text-[var(--cf-accent)]"
              >
                <RotateCcw size={11} />
                {t("ai.retryRun")}
              </button>
            </div>
          )}
          {transcript.map((row) => {
            if (row.kind === "other") return <OtherTurn key={`other-${row.message.seq}`} message={row.message} />;
            const { message, index: i } = row;
            const day = dayDivider(message, session.messages[i - 1], locale);
            return (
              <Fragment key={message.id}>
                {day && (
                  <div className="flex items-center gap-2 pt-1.5">
                    <div className="h-px flex-1 bg-[var(--cf-border)]" />
                    <span className="text-[10.5px] text-[var(--cf-text-muted)]">{day}</span>
                    <div className="h-px flex-1 bg-[var(--cf-border)]" />
                  </div>
                )}
                {/* Above the question the engine started over at (`/clear`, or another account). */}
                {session.messages[i - 1]?.turn !== message.turn &&
                  session.contextResets
                    .filter((reset) => reset.turn === message.turn)
                    .map((reset) => <ResetLine key={`${reset.reason}-${reset.turn}`} reset={reset} />)}
                <ChatMessageBubble
                  message={message}
                  sessionId={session.engineSessionId}
                  actions={actionsByMessage[i]}
                  codeTarget={codeTarget}
                  context={message.role === "assistant" ? message.context : undefined}
                  turnChanges={message.role === "assistant" ? message.changes : undefined}
                />
                {message.role === "assistant" && <TurnNotes message={message} />}
                {message.role === "assistant" &&
                  message.plan &&
                  !message.isError &&
                  i === session.messages.length - 1 &&
                  !session.sending && (
                    <button
                      type="button"
                      onClick={runPlan}
                      className="flex items-center gap-1.5 rounded-lg border border-[var(--cf-border)] px-2 py-1 text-[12px] text-[var(--cf-text)] hover:border-[var(--cf-accent)] hover:text-[var(--cf-accent)]"
                    >
                      <Play size={11} />
                      {t("assistant.runPlan")}
                    </button>
                  )}
              </Fragment>
            );
          })}
          {liveTurns.map(([id, turn]) => (
            <LiveOtherTurn key={`live-${id}`} id={id} turn={turn} />
          ))}
          {waitingResets.map((reset) => (
            <ResetLine key={`${reset.reason}-${reset.turn}`} reset={reset} />
          ))}
          {session.sending && session.runId && (
            <AiRunLog
              runId={session.runId}
              running
              startedAt={session.runStartedAt}
              answering={!!session.streamText}
              showStop={false}
              onRetry={() => useWorkspaceChatStore.getState().retryTurn(conversationId)}
            >
              {session.streamText && <ChatMessageBubble message={PENDING_SHELL} streamText={session.streamText} />}
            </AiRunLog>
          )}
        </div>
      </div>

      <div className="relative shrink-0 border-t border-[var(--cf-border)] px-2.5 pb-2.5 pt-2">
        {showJump && (
          <button
            onClick={() => toBottom(true)}
            title={t("chat.jumpToLatest")}
            aria-label={t("chat.jumpToLatest")}
            className="absolute bottom-full left-1/2 z-10 mb-2 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] text-[var(--cf-text)] shadow-[var(--cf-shadow)] transition-colors hover:bg-[var(--cf-hover)]"
          >
            <ArrowDown size={15} />
          </button>
        )}
        {editing && (
          // Said out loud: the box looks the same either way, and this one replaces the thread from
          // that question on.
          <p className="mb-1.5 flex items-center gap-1.5 px-0.5 text-[11px] text-[var(--cf-text-muted)]">
            <Pencil size={10} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">{t("chat.editingTurn", { n: editing.fromTurn })}</span>
            <button
              type="button"
              onClick={() => {
                useWorkspaceChatStore.getState().cancelEdit(conversationId);
                setDraft("");
              }}
              className="shrink-0 text-[var(--cf-accent)] hover:underline"
            >
              {t("common.cancel")}
            </button>
          </p>
        )}
        {menuOpen && (
          <CommandMenu
            keysRef={slashKeys}
            onDismiss={() => setSlashDismissed(draft)}
            query={slash ?? ""}
            provider={provider}
            surface="workspace"
            scope={{ accountId: account ?? "system", workspaceId, projectId: null, conversationId: session.persisted ? conversationId : null }}
            onRunApp={(command) => {
              setDraft("");
              runAppCommand(command);
            }}
            onInsert={(name) => {
              setDraft(`${name} `);
              boxRef.current?.focus();
            }}
            onPickSkill={(picked) => {
              if (!picked.model_invocable && provider === "claude") {
                setDraft(`/${picked.name} `);
              } else {
                setSkill({ name: picked.name, source: picked.source, path: picked.path });
                setDraft("");
              }
              boxRef.current?.focus();
            }}
          />
        )}
        {mentions.open && !menuOpen && <MentionMenu items={mentions.items} index={mentions.index} onPick={mentions.pick} />}
        <QueuedMessages queue={queue} />
        <HdpTaskBanner workspaceId={workspaceId} conversationId={conversationId} sending={session.sending} />
        {textMenu.menu}
        <div
          ref={composerRef}
          className={`flex flex-col gap-1.5 rounded-xl border bg-[var(--cf-surface-raised)] p-1.5 focus-within:border-[color-mix(in_oklab,var(--cf-accent)_45%,var(--cf-border))] ${
            dropOver ? "border-[var(--cf-accent)]" : "border-[var(--cf-border)]"
          }`}
        >
          <AttachmentBar
            files={staged}
            canSeeImages={readsImages}
            providerLabel={providerDisplayLabel(provider, t)}
            onRemove={(id) => useWorkspaceChatStore.getState().removeAttachment(conversationId, id)}
          />
          {skill && <SkillChip name={skill.name} onRemove={() => setSkill(null)} />}
          <div className="relative flex flex-col">
            <GhostOverlay boxRef={boxRef} text={draft} ghost={completion.ghost} />
            <textarea
              ref={boxRef}
              data-ai-input="inline"
              value={draft}
              rows={1}
              onChange={(e) => {
                setDraft(e.target.value);
                setCaret(e.target.selectionStart);
              }}
              onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
              onPaste={onPaste}
              onContextMenu={textMenu.onField}
              onKeyDown={(e) => {
                // The `/` menu, while it is open: arrows walk it, Enter/Tab pick, Escape hides it.
                if (menuOpen && slashKeys.current?.(e)) return;
                if (mentions.onKeyDown(e)) return;
                // Then a shown suggestion: Tab takes it, Ctrl/Cmd+→ a word, Escape hides it.
                if (completion.onKeyDown(e)) return;
                // Esc leaves an edit: the box goes back to a new question, empty.
                if (e.key === "Escape" && editing && !menuOpen && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  useWorkspaceChatStore.getState().cancelEdit(conversationId);
                  setDraft("");
                  return;
                }
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault();
                  submit();
                }
              }}
              placeholder={
                session.sending
                  ? t("chat.queuePlaceholder")
                  : session.plan
                    ? t("assistant.planPlaceholder")
                    : t("assistant.wsChatPlaceholder", { workspace: workspaceName })
              }
              aria-label={t("assistant.wsChatPlaceholder", { workspace: workspaceName })}
              className="relative max-h-[180px] w-full resize-none bg-transparent px-1.5 py-1 text-[13px] leading-relaxed outline-none placeholder:text-[var(--cf-text-muted)]"
            />
          </div>
          {/* Inside the box: what acts on this message — add to it, dictate it, send it. */}
          {dictating ? (
            <div className="flex items-center gap-1.5 px-0.5">
              <DictationBar />
            </div>
          ) : (
            <div className="flex min-w-0 items-center gap-1.5 px-0.5">
              {/* Files and the CLI's MCP servers (for this conversation once it exists), behind one «+». */}
              <ComposerPlusMenu
                onAttach={() => void attachFiles()}
                attachTitle={readsImages ? t("chat.attach") : t("chat.attachTextOnly", { provider: providerDisplayLabel(provider, t) })}
                renderMcp={(visible, onActive) => (
                  <McpMenu
                    embedded
                    visible={visible}
                    onActive={onActive}
                    provider={provider}
                    scope={{ accountId: account ?? "system", workspaceId, conversationId: session.persisted ? conversationId : null }}
                  />
                )}
              />
              <span className="flex-1" />
              {session.sending ? (
                <>
                  {draft.trim() && (
                    <button
                      onClick={submit}
                      title={t("chat.queueAdd")}
                      aria-label={t("chat.queueAdd")}
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-[var(--cf-border)] text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
                    >
                      <ListPlus size={13} />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => useWorkspaceChatStore.getState().stop(conversationId)}
                    disabled={cancelling}
                    className="flex shrink-0 items-center gap-1 rounded-lg border border-[var(--cf-border)] px-2 py-0.5 text-[11px] text-[var(--cf-text-muted)] hover:border-[var(--cf-danger)] hover:text-[var(--cf-danger)] disabled:opacity-50"
                  >
                    <Square size={9} className="fill-current" />
                    {cancelling ? t("ai.stopping") : t("chat.stop")}
                  </button>
                </>
              ) : (
                <>
                  <DictationMic field={boxRef} className="h-6 w-6" iconSize={13} />
                  <button
                    onClick={submit}
                    disabled={!draft.trim()}
                    title={t("chat.send")}
                    aria-label={t("chat.send")}
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--cf-accent-fill)] text-[var(--cf-on-accent)] hover:bg-[color-mix(in_oklab,var(--cf-accent-fill)_86%,var(--cf-text))] disabled:opacity-40"
                  >
                    <ArrowUp size={13} />
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        {/* Under the box: how the turn will run, and at the far right what the conversation costs. */}
        <div className="@container mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 px-1">
          <ChatModelPicker
            liveModel={session.model || null}
            chatActive={session.messages.length > 0}
            bound={{ provider, model, account }}
            onPick={pickEngine}
          />
          <EffortPicker
            compact
            value={session.effort}
            supported={effortSupported}
            onPick={(level) => void useWorkspaceChatStore.getState().setEffort(conversationId, level)}
          />
          <AnswerLengthPicker compact />
          <CavemanChip
            level={session.cavemanLevel}
            levels={cavemanLevels}
            onPick={(level) => void useWorkspaceChatStore.getState().setCaveman(conversationId, level)}
          />
          {/* Plan mode: read-only turns that answer with a plan, then «Ejecutar el plan». */}
          <button
            type="button"
            onClick={() => useWorkspaceChatStore.getState().setPlan(conversationId, !session.plan)}
            aria-pressed={session.plan}
            aria-label={t("assistant.planMode")}
            title={t("assistant.planModeHint")}
            className={`flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] ${
              session.plan
                ? "bg-[color-mix(in_oklab,var(--cf-accent)_14%,transparent)] text-[var(--cf-accent)]"
                : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
            }`}
          >
            <ListChecks size={13} />
            <span className="hidden @[26rem]:inline">{t("assistant.planMode")}</span>
          </button>
          {/* Restringido (destructive things ask) or Completo (nothing asks) — `lib/chatPermissions`. */}
          <PermissionsPicker
            value={session.permissions}
            planMode={session.plan}
            onPick={(next) => useWorkspaceChatStore.getState().setPermissions(conversationId, next)}
          />
          {contextReading && (
            <span className="ml-auto flex shrink-0 items-center">
              <ContextMeter reading={contextReading} />
            </span>
          )}
        </div>
      </div>
      {applyRequest && codeProject && (
        <Suspense fallback={null}>
          <ApplyCodeModal request={applyRequest} repoPath={codeProject.local_path} />
        </Suspense>
      )}
    </div>
  );
}

/** This workspace's chats, newest first: open one, or delete it. */
function HistoryMenu({ workspaceId, current }: { workspaceId: string; current: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const list = useWorkspaceChatStore((s) => s.listByWorkspace[workspaceId] ?? EMPTY_WS_LIST);
  const locale = useLanguageStore((s) => s.language) === "es" ? "es-ES" : "en-US";
  useEffect(() => {
    if (open) void useWorkspaceChatStore.getState().loadList(workspaceId);
  }, [open, workspaceId]);
  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={t("assistant.wsChatHistory")}
        aria-label={t("assistant.wsChatHistory")}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex h-5 w-5 items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
      >
        <History size={12} />
      </button>
      {open && (
        // Grouped by day, one line a chat: the title, and the time it was last touched on the
        // right. Two lines a row with the full date on each repeated the same day down the list
        // and made a long history twice as tall to scan (user ask, 2026-11-23).
        <div role="menu" className={`absolute right-0 top-full z-40 mt-1 max-h-80 w-80 max-w-[85vw] overflow-y-auto ${popoverClass}`}>
          {list.length === 0 && <p className="px-2.5 py-2 text-[12px] text-[var(--cf-text-faint)]">{t("assistant.wsChatNoHistory")}</p>}
          {groupByDay(list, locale, t).map((group) => (
            <div key={group.key} role="group" aria-label={group.label} className="pb-1 last:pb-0">
              <div className="px-2 pb-0.5 pt-1.5 text-[10.5px] font-medium text-[var(--cf-text-faint)]">{group.label}</div>
              {group.rows.map((row) => {
                const isCurrent = row.id === current;
                const name = row.title || t("assistant.newChat");
                return (
                  <div
                    key={row.id}
                    className={`group relative flex h-7 items-center rounded-md transition-colors duration-100 ${
                      isCurrent ? "bg-[var(--cf-hover)]" : "hover:bg-[var(--cf-hover)]"
                    }`}
                  >
                    <button
                      role="menuitem"
                      aria-current={isCurrent || undefined}
                      onClick={() => {
                        setOpen(false);
                        if (!isCurrent) openWorkspaceChat(workspaceId, { conversationId: row.id });
                      }}
                      title={name}
                      className="flex h-full min-w-0 flex-1 items-center gap-2 pl-2 pr-8 text-left"
                    >
                      <span
                        aria-hidden
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${isCurrent ? "bg-[var(--cf-accent)]" : "bg-transparent"}`}
                      />
                      <span className={`min-w-0 flex-1 truncate text-[12.5px] ${isCurrent ? "font-medium text-[var(--cf-text)]" : "text-[var(--cf-text)]"}`}>
                        {name}
                      </span>
                    </button>
                    {/* The time and the delete button share the row's right end: the time at rest,
                        the button under the pointer or the keyboard. */}
                    <span className="pointer-events-none absolute right-2 text-[11px] tabular-nums text-[var(--cf-text-faint)] group-focus-within:opacity-0 group-hover:opacity-0">
                      {new Date(row.updatedAt).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void confirmAction(t("assistant.wsChatDeleteConfirm", { name })).then((ok) => {
                          if (!ok) return;
                          // Closed only when it was deleted: a running chat is refused, and its tab stays.
                          void useWorkspaceChatStore.getState().remove(row.id).then((deleted) => {
                            if (deleted) useAiPanelStore.getState().close(`wschat:${row.id}`, workspaceId);
                          });
                        });
                      }}
                      title={t("common.delete")}
                      aria-label={`${t("common.delete")}: ${name}`}
                      className="absolute right-1 flex h-5 w-5 items-center justify-center rounded text-[var(--cf-text-muted)] opacity-0 hover:text-[var(--cf-danger)] focus:opacity-100 group-hover:opacity-100"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** A history list split into days, newest first as it comes: «Hoy», «Ayer», then the date. */
function groupByDay<R extends { updatedAt: string | number }>(
  rows: readonly R[],
  locale: string,
  t: ReturnType<typeof useT>,
): { key: string; label: string; rows: R[] }[] {
  const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const now = new Date();
  const today = dayKey(now);
  const yesterday = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  const groups: { key: string; label: string; rows: R[] }[] = [];
  for (const row of rows) {
    const date = new Date(row.updatedAt);
    const key = dayKey(date);
    let group = groups[groups.length - 1];
    if (!group || group.key !== key) {
      const label =
        key === today
          ? t("assistant.today")
          : key === yesterday
            ? t("assistant.yesterday")
            : date.toLocaleDateString(locale, {
                weekday: "short",
                day: "numeric",
                month: "short",
                ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
              });
      group = { key, label, rows: [] };
      groups.push(group);
    }
    group.rows.push(row);
  }
  return groups;
}

/** The line drawn above the question the engine started over at. */
function ResetLine({ reset }: { reset: ContextReset }) {
  const t = useT();
  const account = reset.reason === "account";
  const label = account ? t("assistant.accountBreak") : t("assistant.contextCleared");
  const rule = account ? "bg-[color-mix(in_oklab,var(--cf-warning)_40%,transparent)]" : "bg-[var(--cf-border)]";
  const Icon = account ? UsersRound : Eraser;
  return (
    <div role="separator" aria-label={label} className="flex items-center gap-2 py-1">
      <div className={`h-px flex-1 ${rule}`} />
      <span className={`flex min-w-0 items-center gap-1 text-[11px] font-medium ${account ? "text-[var(--cf-warning)]" : "text-[var(--cf-text-muted)]"}`}>
        <Icon size={11} className="shrink-0" />
        <span className="truncate">{label}</span>
      </span>
      <div className={`h-px flex-1 ${rule}`} />
    </div>
  );
}

/**
 * «n repos» — which repositories the chat can see, and which of them this conversation is about.
 *
 * Shows `ready/total` in the warning colour when a folder is gone or is no repository; the popover
 * lists every repository with its branch and state, and a checkbox each to limit the conversation
 * to some of them (`scope`: project ids, `null` for all). Opens on click or Enter/Space, closes on
 * Escape or a click outside.
 */
function ReposChip({
  rows,
  total,
  scope,
  onScope,
}: {
  rows: RepoRow[];
  total: number;
  scope: string[] | null;
  onScope: (ids: string[] | null) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const ready = reposReady(rows);
  const problems = rows.length - ready;
  const picked = scope ? rows.filter((row) => scope.includes(row.id)) : rows;
  const label =
    problems > 0
      ? t("assistant.wsChatReposPartial", { on: ready, n: rows.length })
      : scope && picked.length < rows.length
        ? t("assistant.wsChatReposScoped", { on: picked.length, n: rows.length })
        : t("assistant.wsChatRepos", { n: rows.length > 0 ? rows.length : total });
  const toggle = (id: string) => {
    const current = scope ?? rows.map((row) => row.id);
    const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
    // Everything ticked is «all»; nothing ticked would answer about nothing, so it is refused.
    if (next.length === 0) return;
    onScope(next.length === rows.length ? null : next);
  };
  return (
    // A flex box, so the button inside shrinks with it and its label truncates. As a plain block the
    // box shrank and the button kept its width, painting «10 repos» under the plan badge beside it
    // (user report, 2026-11-23).
    <div ref={ref} className="relative flex min-w-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${label}. ${t("assistant.wsChatReposOpen")}`}
        title={problems > 0 ? t("assistant.wsChatReposProblem") : t("assistant.wsChatHint")}
        className={`inline-flex min-w-0 max-w-full items-center gap-1 rounded-md px-1 py-0.5 hover:bg-[var(--cf-hover)] ${
          problems > 0 ? "text-[var(--cf-warning)]" : "text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
        }`}
      >
        <FolderGit2 size={11} className="shrink-0" />
        <span className="truncate">{label}</span>
      </button>
      {open && (
        <div role="dialog" aria-label={t("assistant.wsChatReposTitle")} className={`absolute left-0 top-full z-40 mt-1 max-h-72 w-72 max-w-[85vw] overflow-y-auto ${popoverClass}`}>
          {rows.length === 0 && <p className="px-2.5 py-2 text-[12px] text-[var(--cf-text-faint)]">{t("assistant.wsChatReposNone")}</p>}
          {rows.map((row) => {
            const checked = !scope || scope.includes(row.id);
            return (
              <label key={row.id} className="flex cursor-pointer items-start gap-2 px-2.5 py-1.5 text-[12px] hover:bg-[var(--cf-hover)]">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={row.state === "missing"}
                  onChange={() => toggle(row.id)}
                  className="mt-0.5 shrink-0"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[var(--cf-text)]" title={row.path}>{row.name}</span>
                  <span
                    className={`block truncate text-[11px] ${row.state === "ok" ? "text-[var(--cf-text-muted)]" : "text-[var(--cf-warning)]"}`}
                  >
                    {row.state === "missing"
                      ? t("assistant.wsChatRepoMissing")
                      : row.state === "notRepo"
                        ? t("assistant.wsChatRepoNotGit")
                        : row.branch || row.path}
                  </span>
                </span>
              </label>
            );
          })}
          {scope && (
            <button
              type="button"
              onClick={() => onScope(null)}
              className="w-full border-t border-[var(--cf-border)] px-2.5 py-1.5 text-left text-[11.5px] text-[var(--cf-accent)] hover:underline"
            >
              {t("assistant.wsChatReposAll")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** The quiet line under an answer: folders where its edits cannot be undone. What the turn cost is
 *  not repeated here — the bubble's stamp already shows it (↑ ↓ $) on the line just above. */
function TurnNotes({ message }: { message: WsChatMessage }) {
  const t = useT();
  const notes = turnNotes(message, t);
  if (!notes.unprotected) return null;
  return (
    <div className="space-y-0.5 px-0.5">
      {notes.unprotected && (
        <p className="flex items-start gap-1 text-[11px] text-[var(--cf-warning)]" title={message.unprotectedDirs?.join("\n")}>
          <AlertCircle size={11} className="mt-0.5 shrink-0" />
          <span className="min-w-0">{notes.unprotected}</span>
        </p>
      )}
    </div>
  );
}
