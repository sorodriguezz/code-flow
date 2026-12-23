import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { ArrowUp, ListPlus, Paperclip, Pause, Pencil, Pin, Square, Target, X } from "lucide-react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { AttachmentBar } from "../chat/AttachmentBar";
import { shiftMarkers } from "../../lib/attachmentMarkers";
import { useAttachmentMarkers } from "../chat/useAttachmentMarkers";
import { hasMarkers, MarkerOverlay, NO_WRITING_SUGGESTIONS } from "../chat/MarkerOverlay";
import { SkillChip } from "../chat/ChatComposer";
import { CommandMenu, appCommandFor, cliEscape, isComposerCommand, type ChatAppCommand, type CommandSurface } from "../chat/CommandMenu";
import { ComposerPicker } from "../chat/ComposerPicker";
import { ShellRunStrip } from "../chat/ShellRunStrip";
import { BtwCards } from "../chat/BtwCards";
import { Select } from "../common/Select";
import { useChatPrefixes } from "./useChatPrefixes";
import type { PrefixRepo } from "../../lib/chatPrefixes";
import { ComposerAction } from "../chat/ComposerActions";
import { PromptsButton, useDeletePrompt } from "../chat/PromptsButton";
import { ComposerCommandsHelp, startWith } from "../chat/ComposerCommandsHelp";
import { McpMenu } from "../chat/McpMenu";
import { MentionMenu, useMentions } from "../chat/MentionMenu";
import { QueuedMessages, type ComposerQueue } from "../chat/QueuedMessages";
import { GhostOverlay, useComposerGhost } from "../chat/useComposerGhost";
import { useTextMenu } from "../common/TextMenu";
import { isImeKey, isSendKey, ownsChatKey } from "../chat/chatKeys";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { DictationBar, DictationMic, useDictatingHere } from "../dictation/DictationControls";
import { HdpTurnBanner } from "./HdpTurnBanner";
import { PinContextDialog, PinnedChips, type PinScope } from "./PinnedContext";
import { FOCUS_CHAT_EVENT, SEND_CHAT_EVENT, takePendingSend } from "../../lib/aiPanelNav";
import { PLAN_CHAT_EVENT } from "../../lib/assistantKeys";
import { providerDisplayLabel } from "../../lib/aiProviders";
import { askedQuestions, stepHistory } from "../../lib/composerHistory";
import type { ChatAttachment, SkillPick } from "../../lib/tauri/chatCommands";
import { useAutosizeTextarea } from "../../lib/useAutosizeTextarea";
import { isImagePath, useImageDrop } from "../../lib/useImageDrop";
import { useModelReadsImages } from "../../lib/useModelReadsImages";
import { isMac } from "../../lib/platform";
import { useAiPanelStore } from "../../state/aiPanelStore";
import { useChatQueue, useChatQueueHold, type QueuedChatMessage } from "../../state/chatQueueStore";
import { registerDictationSend } from "../../state/dictationStore";
import { useT } from "../../state/languageStore";
import { cancelQuotaResume, resumeQuotaNow, useQuotaResumeAt } from "../../state/quotaResumeStore";
import { EMPTY_PROMPTS, useSavedPromptsStore } from "../../state/savedPromptsStore";
import { useToastStore } from "../../state/toastStore";
import { useTreeDragStore } from "../../state/treeDragStore";
import { BackgroundDock } from "../chat/BackgroundDock";
import { SecretBox, usePastedSecrets } from "../chat/SecretBox";
import { useRunSettled } from "../../state/aiRunStore";

/** Roughly eight lines; past it the box scrolls instead of eating the transcript. */
const MAX_COMPOSER_HEIGHT = 180;

/**
 * What a chat's store does for the composer. The repository chat and the workspace chat keep their
 * turns in different stores (`chatStore`, `workspaceChatStore`) with the same verbs; this is those
 * verbs, so the box in front of them is one component and cannot drift between the two.
 */
export interface ComposerOps {
  /** Sends `text` as the next question — or queues it, while a turn runs. */
  send: (text: string, skill: SkillPick | null) => void;
  /** «Editar y reenviar» is in progress: Enter replaces the thread from that question on. */
  isEditing: () => boolean;
  /** Resolves `true` once the thread was cut and the question sent; `false` when declined or refused. */
  sendEdit: (text: string, skill: SkillPick | null) => Promise<boolean>;
  cancelEdit: () => void;
  runAppCommand: (command: ChatAppCommand, args: string) => void;
  stop: () => void;
  /** «Pausar», beside Stop (`chat_pause.rs`). Absent where a turn cannot be carried on. */
  pause?: () => void;
  /** The file staged, or `null` when it could not be — only a staged file gets its `[[n]]`. */
  attachPath: (path: string) => Promise<ChatAttachment | null>;
  attachBytes: (name: string, data: Uint8Array) => Promise<ChatAttachment | null>;
  removeAttachment: (id: string) => void;
  discardQueued: (id: string) => void;
  /** Takes a queued message back out; its files return to the composer with it. */
  takeQueued: (id: string) => QueuedChatMessage | null;
  resumeQueue: () => void;
  /** «Enviar ahora» on a queued message, beside `pause`: absent where a turn cannot be paused. */
  sendQueuedNow?: (id: string) => void;
  discardAllQueued: () => void;
}

export interface PanelComposerProps {
  surface: Extract<CommandSurface, "panel" | "workspace">;
  /** The tab's key: what the draft is filed under, and what «Preguntar al chat» addresses. */
  tabKey: string;
  conversationId: string;
  workspaceId: string | null;
  /** The repository chat's repository; `null` in a workspace chat. */
  projectId: string | null;
  boxRef: RefObject<HTMLTextAreaElement | null>;
  provider: string;
  model: string;
  account: string | null;
  sending: boolean;
  /** The running turn, for the processes it leaves in the background (`BackgroundDock`): once it
   *  answered and only waits for them, the box sends again. */
  runId?: string | null;
  onRestartTurn?: () => void;
  cancelling: boolean;
  planMode: boolean;
  /** Guide mode, read with `planMode` — see `lib/chatMode`. */
  guideMode?: boolean;
  /** The conversation has a row on disk — before that, MCP switches are held by `mcpHeld`. */
  persisted: boolean;
  messages: readonly { role: string; content: string }[];
  /** The idle placeholder, and the box's name for a screen reader. */
  askLabel: string;
  /** Where the chat is, in words, for the local completion model. */
  ghostPlace: string;
  /** What `@` offers: one repository's paths and symbols, or the workspace's repositories. */
  mention: { repoPath?: string | null; repos?: { name: string; path: string }[] };
  staged: ChatAttachment[];
  /** The repositories a pinned file may come from: the repository chat's one, the workspace chat's all. */
  pinProjects: readonly { id: string; name: string; local_path: string }[];
  editing: { fromTurn: number } | null;
  queueKey: string;
  ops: ComposerOps;
  /** MCP switches picked before the conversation exists, written onto the row its first question makes. */
  mcpHeld?: { switches: Record<string, boolean>; onSet: (server: string, enabled: boolean) => void };
  /** After a question went out: the tab is no longer a blank chat, and the view goes to the newest turn. */
  onSent: () => void;
  /** Plan mode on or off — the keyboard's way to the chip under the box (`lib/assistantKeys`). */
  onTogglePlan: () => void;
  onOpenTerminal?: () => void;
  /** Where `!`, `&` and the repository commands (`/diff`, `/test`…) run: the repository chat's one,
   *  the workspace chat's all — the chip in `!` mode, or `/repo`, picks among them. */
  repos?: readonly PrefixRepo[];
}

const NO_REPOS: readonly PrefixRepo[] = [];

/**
 * The composer of the assistant's two chats — the repository's and the workspace's.
 *
 * Everything that is about *writing the next message* lives here: the draft (kept per tab, so it
 * outlives a tab switch and a restart), the `/` menu and the `@` menu, the skill picked for the
 * turn, files picked, pasted or dropped, the queue strip, dictation, and the keys — Enter sends,
 * Shift+Enter breaks the line, Esc leaves an edit or stops the running turn, ↑/↓ in an empty box
 * walk the questions already asked. What a turn *is* stays in each chat's store, behind `ops`.
 */
export function PanelComposer(props: PanelComposerProps) {
  const { surface, tabKey, conversationId, workspaceId, projectId, boxRef, provider, model, account, cancelling, planMode, persisted, messages, askLabel, staged, editing, queueKey } = props;
  const settled = useRunSettled(props.runId);
  const sending = props.sending && !settled;
  const t = useT();
  // The chat's pinned context (`lib/chatPins`): its chips above the box, its dialog behind the pin button.
  const [pinsOpen, setPinsOpen] = useState(false);
  const pinProjects = props.pinProjects;
  const pinScope = useMemo<PinScope>(
    () => ({ conversationId, workspaceId, projects: pinProjects, spans: surface === "workspace" }),
    [conversationId, workspaceId, pinProjects, surface],
  );
  const ops = useRef(props.ops);
  ops.current = props.ops;
  const onSent = useRef(props.onSent);
  onSent.current = props.onSent;
  const togglePlan = useRef(props.onTogglePlan);
  togglePlan.current = props.onTogglePlan;

  const draft = useAiPanelStore((s) => s.drafts[tabKey] ?? "");
  const setDraft = (text: string) => useAiPanelStore.getState().setDraft(tabKey, text);
  useAutosizeTextarea(boxRef, draft, MAX_COMPOSER_HEIGHT);
  /** Where the caret is in the box — what the `@` menu reads the mention being typed from. */
  const [caret, setCaret] = useState(0);
  // A command or prefix picked from the «/» list goes at the start of the box, where it acts.
  const insertAtStart = (text: string) => {
    const { draft: next, caret: at } = startWith(useAiPanelStore.getState().drafts[tabKey] ?? "", text);
    setDraft(next);
    requestAnimationFrame(() => {
      const box = boxRef.current;
      if (!box) return;
      box.focus();
      box.setSelectionRange(at, at);
      setCaret(at);
    });
  };
  const mentions = useMentions({
    ...props.mention,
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

  // `!`, `&`, `#`, `:`, `+`, `?` and the commands that act here (`/goal`, `/diff`, `/test`…).
  const lastAnswer = useMemo(() => [...messages].reverse().find((m) => m.role === "assistant")?.content ?? null, [messages]);
  const prefixes = useChatPrefixes({
    tabKey,
    conversationId,
    workspaceId,
    repos: props.repos ?? NO_REPOS,
    draft,
    setDraft,
    caret,
    sending: props.sending,
    cancelling,
    ops,
    onSent: () => onSent.current(),
    lastAnswer,
    messages,
    provider,
    model,
    mcpScope: { accountId: account ?? "system", workspaceId, projectId, conversationId: projectId ? null : persisted ? conversationId : null },
    mcpHeld: props.mcpHeld,
  });
  const shellMode = prefixes.prefix === "!" || prefixes.prefix === "&";
  const pickerKeys = prefixes.pickerKeys;

  // The skill staged for the next question — dropped when the engine changes, since a skill is one
  // CLI's and the next engine may not have it.
  const [skill, setSkill] = useState<SkillPick | null>(null);
  const skillProvider = useRef(provider);
  useEffect(() => {
    if (skillProvider.current === provider) return;
    skillProvider.current = provider;
    setSkill(null);
  }, [provider]);

  /** The `/` menu is open while the draft is one token that begins with a slash. */
  const slash = draft.startsWith("/") && !draft.includes("\n") ? draft.slice(1).toLowerCase() : null;
  // Escape hides the `/` menu for the draft it was pressed on; typing brings it back.
  const [slashDismissed, setSlashDismissed] = useState<string | null>(null);
  const menuOpen = slash !== null && !slash.includes(" ") && slashDismissed !== draft;
  /** The open `/` menu's key handler — arrows, Enter / Tab, Escape — called before the box's own. */
  const slashKeys = useRef<((e: ReactKeyboardEvent) => boolean) | null>(null);

  // A token in the message: it waits, with an offer to keep it out of the conversation.
  const pasted = usePastedSecrets({ conversationId, text: draft, setText: setDraft, send: () => submitRef.current() });

  const submit = (mod = false) => {
    // From the store, not the render: a send asked for from outside can land before the re-render.
    const text = (useAiPanelStore.getState().drafts[tabKey] ?? "").trim();
    if (!text) return;
    // `//name`: the CLI's own command that an app command of the same name hides — sent as `/name`,
    // past the prefixes, the app's commands and the `#` note (which would become its arguments).
    const escaped = cliEscape(text);
    if (escaped) {
      if (pasted.check(text)) return;
      ops.current.send(escaped, skill);
      setDraft("");
      setSkill(null);
      onSent.current();
      return;
    }
    // `!ls`, `&pnpm dev`, `+note …`, `?…`, `:notes isle …` — run here, never sent as written.
    if (prefixes.submit(text, mod)) return;
    // A typed app command runs instead of being sent — `/clear` must not reach a model as seven
    // characters. Anything else starting with a slash is the CLI's, and goes through as written.
    const command = appCommandFor(text, surface);
    if (command) {
      ops.current.cancelEdit();
      setDraft("");
      if (isComposerCommand(command.id)) prefixes.runCommand(command.id, command.args);
      else ops.current.runAppCommand(command.id, command.args);
      return;
    }
    if (pasted.check(text)) return;
    // A `#123` in the words: the model is told what each reference is, so it reads it first.
    const outgoing = prefixes.outgoing(text);
    if (ops.current.isEditing()) {
      // The box keeps its text until the thread was cut (the user may decline, or the cut be refused).
      void ops.current.sendEdit(outgoing, skill).then((sent) => {
        if (!sent) return;
        setDraft("");
        setSkill(null);
        onSent.current();
      });
      return;
    }
    ops.current.send(outgoing, skill);
    setDraft("");
    setSkill(null);
    onSent.current();
  };
  const submitRef = useRef(submit);
  submitRef.current = submit;

  // «Dictar»: stop-and-send runs the submit of the latest render.
  useEffect(() => registerDictationSend(boxRef.current, () => submitRef.current()), [boxRef]);
  const dictating = useDictatingHere(boxRef);

  // «Preguntar al chat» put text in this tab's draft: the box takes focus, the caret at the end —
  // or, asked to send, the draft goes as it stands.
  useEffect(() => {
    const onFocus = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== tabKey) return;
      const box = boxRef.current;
      if (!box) return;
      box.focus();
      const end = box.value.length;
      box.setSelectionRange(end, end);
      setCaret(end);
    };
    const onSend = (event: Event) => {
      if ((event as CustomEvent<string>).detail === tabKey && takePendingSend(tabKey)) submitRef.current();
    };
    // Opened for it, and mounted after the event went out.
    if (takePendingSend(tabKey)) requestAnimationFrame(() => submitRef.current());
    const onPlan = (event: Event) => {
      if ((event as CustomEvent<string>).detail === tabKey) togglePlan.current();
    };
    window.addEventListener(FOCUS_CHAT_EVENT, onFocus);
    window.addEventListener(SEND_CHAT_EVENT, onSend);
    window.addEventListener(PLAN_CHAT_EVENT, onPlan);
    return () => {
      window.removeEventListener(FOCUS_CHAT_EVENT, onFocus);
      window.removeEventListener(SEND_CHAT_EVENT, onSend);
      window.removeEventListener(PLAN_CHAT_EVENT, onPlan);
    };
  }, [tabKey, boxRef]);

  // An edit whose text was emptied is no edit any more.
  useEffect(() => {
    if (!draft.trim()) ops.current.cancelEdit();
  }, [draft, conversationId]);

  // ── Attachments ───────────────────────────────────────────────────────────────────────────
  // Any file, not only images: copied into the conversation's own folder when picked, pasted or
  // dropped, and named to the engine with the next question, which reads it with its own
  // file-reading tool. `readsImages` decides what the chip promises about an *image* — the one kind
  // of file some engines cannot look at — never whether attaching is offered.
  const readsImages = useModelReadsImages(provider, model);
  const providerLabel = providerDisplayLabel(provider, t);
  const noteBlindImage = () => useToastStore.getState().pushToast(t("chat.attachImageBlind", { provider: providerLabel }), "info");
  // Each file staged also puts its `[[n]]` in the text, where the caret was, so the message can say
  // which file it means; removing either one takes the other with it (`useAttachmentMarkers`).
  const markers = useAttachmentMarkers({
    boxRef,
    draft: () => useAiPanelStore.getState().drafts[tabKey] ?? "",
    setDraft: (text, at) => {
      setDraft(text);
      setCaret(at);
    },
    staged,
    remove: (id) => ops.current.removeAttachment(id),
  });
  const attachPaths = async (paths: string[]) => {
    await markers.attachAll(paths.map((path) => () => ops.current.attachPath(path)));
    boxRef.current?.focus();
  };
  const attachFiles = async () => {
    // No extension filter: the engines read files, so narrowing the dialog to images offered the
    // half that works in fewer places.
    const picked = await openDialog({ multiple: true });
    await attachPaths(typeof picked === "string" ? [picked] : Array.isArray(picked) ? picked : []);
  };
  const composerRef = useRef<HTMLDivElement>(null);
  const attachPathsRef = useRef(attachPaths);
  attachPathsRef.current = attachPaths;
  const readsImagesRef = useRef(readsImages);
  readsImagesRef.current = readsImages;
  const noteBlindImageRef = useRef(noteBlindImage);
  noteBlindImageRef.current = noteBlindImage;
  const dropOver = useImageDrop(
    composerRef,
    (paths) => {
      // An image dropped on an engine that cannot look at one is kept, not refused: the file is
      // still there to be read, and the notice says what will happen to it.
      if (!readsImages && paths.some(isImagePath)) noteBlindImage();
      void attachPaths(paths);
    },
    () => true,
  );
  // A file dragged from the explorer and let go over the box: attached, like one dropped from the
  // file manager. The explorer's drag is pointer-driven (Tauri takes the HTML5 one), so it arrives
  // as an event on the element under the pointer, with absolute paths.
  const treeDragging = useTreeDragStore((s) => s.drag !== null);
  const [treeOver, setTreeOver] = useState(false);
  useEffect(() => {
    const host = composerRef.current;
    if (!host) return;
    const onExplorerDrop = (event: Event) => {
      const paths = (event as CustomEvent<string[]>).detail;
      if (!Array.isArray(paths) || paths.length === 0) return;
      if (!readsImagesRef.current && paths.some(isImagePath)) noteBlindImageRef.current();
      void attachPathsRef.current(paths);
    };
    host.addEventListener("cf-explorer-drop", onExplorerDrop);
    return () => host.removeEventListener("cf-explorer-drop", onExplorerDrop);
  }, []);
  /** A screenshot pasted into the box becomes an attachment, exactly as a dropped image does — for a
   *  model that cannot see one, with the same notice. Text pastes are left alone. */
  const onPaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const item = Array.from(event.clipboardData.items).find((entry) => entry.type.startsWith("image/"));
    const file = item?.getAsFile();
    if (!file) return;
    event.preventDefault();
    if (!readsImages) noteBlindImage();
    const extension = (file.type.split("/")[1] ?? "png").replace(/[^a-z0-9]/gi, "") || "png";
    void markers.attachAll([async () => ops.current.attachBytes(`${t("chat.pastedName")}.${extension}`, new Uint8Array(await file.arrayBuffer()))]);
  };
  /** Right-click in the box: Cut / Copy / Paste. */
  const textMenu = useTextMenu();

  // ── Queue ─────────────────────────────────────────────────────────────────────────────────
  const queuedMessages = useChatQueue(queueKey);
  const queueHeld = useChatQueueHold(queueKey);
  const autoResumeAt = useQuotaResumeAt(queueKey);
  const queue = useMemo<ComposerQueue>(
    () => ({
      items: queuedMessages,
      held: queueHeld,
      busy: props.sending,
      onRemove: (id) => ops.current.discardQueued(id),
      // Back into the box, in front of whatever is there: it was written first. Its skill comes
      // back with it — it was an ingredient of that message, not of the next one typed.
      onEdit: (id) => {
        const item = ops.current.takeQueued(id);
        if (!item) return null;
        // Its files go back in front of the ones staged now, so this draft's markers move up by as many.
        const current = shiftMarkers(useAiPanelStore.getState().drafts[tabKey] ?? "", item.attachments?.length ?? 0);
        useAiPanelStore.getState().setDraft(tabKey, current.trim() ? `${item.text}\n${current}` : item.text);
        if (item.skill) setSkill(item.skill);
        boxRef.current?.focus();
        return item;
      },
      onResume: () => {
        const retriedFailedTurn = resumeQuotaNow(queueKey);
        if (retriedFailedTurn) return;
        ops.current.resumeQueue();
      },
      onSendNow: ops.current.sendQueuedNow ? (id) => ops.current.sendQueuedNow?.(id) : undefined,
      onDiscardAll: () => ops.current.discardAllQueued(),
      autoResumeAt,
      onCancelAutoResume: () => cancelQuotaResume(queueKey),
    }),
    [queuedMessages, queueHeld, props.sending, tabKey, queueKey, autoResumeAt, boxRef],
  );

  // ── Saved prompts ─────────────────────────────────────────────────────────────────────────
  // Kept from the «Prompts» button, and offered there and in the `/` menu (`lib/savedPrompts`).
  // Read the first time either opens.
  const prompts = useSavedPromptsStore((s) => (workspaceId ? s.byWorkspace[workspaceId] : undefined)) ?? EMPTY_PROMPTS;
  useEffect(() => {
    if (workspaceId && menuOpen) useSavedPromptsStore.getState().ensureLoaded(workspaceId);
  }, [workspaceId, menuOpen]);
  const deletePrompt = useDeletePrompt(workspaceId);
  /** Puts a saved prompt after what is already written, which it never replaces. */
  const insertPrompt = (text: string) => {
    const written = (useAiPanelStore.getState().drafts[tabKey] ?? "").trimEnd();
    setDraft(written ? `${written}\n\n${text}` : text);
    requestAnimationFrame(() => {
      const box = boxRef.current;
      if (!box) return;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
      setCaret(box.value.length);
    });
  };

  /** Ghost text from the local completion model, when it is on — see `useComposerGhost`. */
  const completion = useComposerGhost({
    boxRef,
    text: draft,
    setText: setDraft,
    context: { place: props.ghostPlace, lastAnswer },
    suppressed: menuOpen || mentions.open || shellMode || prefixes.picker !== null,
  });

  // ↑/↓ in an empty box: the questions already asked here (`lib/composerHistory`).
  const history = useMemo(() => askedQuestions(messages), [messages]);
  const historyAt = useRef<number | null>(null);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    // The `/` menu, while it is open: arrows walk it, Enter/Tab pick, Escape hides it.
    if (menuOpen && slashKeys.current?.(e)) return;
    // A prefix's list (`:` actions, `+` captures, `#` references, `/run`'s scripts) the same way.
    if (!menuOpen && prefixes.picker && pickerKeys.current?.(e)) return;
    // The `@` menu takes its keys first: arrows walk it, Enter/Tab pick, Escape hides it.
    if (mentions.onKeyDown(e)) return;
    // Then a shown suggestion: Tab takes it, Ctrl/Cmd+→ a word, Escape hides it.
    if (completion.onKeyDown(e)) return;
    const composing = isImeKey(e);
    // `!` and `&`: Enter runs, ⌘/Ctrl+Enter runs and sends the output now, Esc empties the box.
    if (shellMode && !composing && e.key === "Enter" && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      submit(isMac() ? e.metaKey : e.ctrlKey);
      return;
    }
    if (shellMode && !composing && e.key === "Escape" && !sending) {
      e.preventDefault();
      setDraft("");
      return;
    }
    // Esc leaves an edit: the box goes back to a new question, empty.
    if (e.key === "Escape" && editing && !menuOpen && !composing) {
      e.preventDefault();
      ops.current.cancelEdit();
      setDraft("");
      return;
    }
    // Esc stops the running turn from the box. The `/` menu's own Escape is left to it, and a key an
    // input method is using is not ours.
    if (e.key === "Escape" && sending && !menuOpen && !composing) {
      e.preventDefault();
      ops.current.stop();
      return;
    }
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && !menuOpen && !composing) {
      const step = stepHistory(history, historyAt.current, draft, e.key === "ArrowUp" ? "up" : "down");
      if (step) {
        e.preventDefault();
        historyAt.current = step.at;
        setDraft(step.text);
        requestAnimationFrame(() => {
          const box = boxRef.current;
          if (!box) return;
          box.setSelectionRange(box.value.length, box.value.length);
          setCaret(box.value.length);
        });
        return;
      }
    }
    // Enter sends; Shift+Enter breaks the line — or ⌘Enter sends, with the setting on. Never
    // mid-composition: an input method uses Enter to accept a candidate (`isSendKey`).
    if (isSendKey(e)) {
      e.preventDefault();
      submit();
    }
  };

  // ⇧Tab in the box moves to the next mode — Editar, Plan, Guía (as plan mode in Claude Code), unless a menu is open — there Tab picks.
  // ⌘U attaches, like the paperclip.
  useShortcutHandlers(
    {
      "chat.planModeComposer": () => {
        if (menuOpen || mentions.open || prefixes.picker) return false;
        togglePlan.current();
      },
    },
    { root: boxRef },
  );
  useShortcutHandlers(
    {
      "chat.attach": (event) => {
        if (!ownsChatKey(composerRef.current, event)) return false;
        void attachFiles();
      },
    },
    { root: composerRef },
  );

  return (
    <>
      {editing && (
        // Said out loud: the box looks the same either way, and this one replaces the thread from
        // that question on.
        <p className="mb-1.5 flex items-center gap-1.5 px-0.5 text-[11px] text-[var(--cf-text-muted)]">
          <Pencil size={10} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{t("chat.editingTurn", { n: editing.fromTurn })}</span>
          <button
            type="button"
            onClick={() => {
              ops.current.cancelEdit();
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
          surface={surface}
          scope={{ accountId: account ?? "system", workspaceId, projectId, conversationId: persisted ? conversationId : null }}
          onInsert={(name) => {
            setDraft(`${name} `);
            boxRef.current?.focus();
          }}
          onPickSkill={(picked) => {
            // A Claude skill only a person may start runs as its own slash command.
            if (!picked.model_invocable && provider === "claude") {
              setDraft(`/${picked.name} `);
            } else {
              setSkill({ name: picked.name, source: picked.source, path: picked.path });
              setDraft("");
            }
            boxRef.current?.focus();
          }}
          onOpenTerminal={props.onOpenTerminal}
          prompts={prompts}
          onPickPrompt={(prompt) => {
            setDraft(prompt.text);
            requestAnimationFrame(() => {
              const box = boxRef.current;
              if (!box) return;
              box.focus();
              box.setSelectionRange(box.value.length, box.value.length);
              setCaret(box.value.length);
            });
          }}
          onDeletePrompt={(prompt) => void deletePrompt(prompt.name)}
        />
      )}
      {prefixes.picker && !menuOpen && !mentions.open && (
        <ComposerPicker model={prefixes.picker} keysRef={pickerKeys} onDismiss={prefixes.dismissPicker} />
      )}
      {mentions.open && !menuOpen && <MentionMenu items={mentions.items} index={mentions.index} onPick={mentions.pick} listboxId={mentions.listboxId} />}
      <ShellRunStrip tabKey={tabKey} repos={props.repos ?? NO_REPOS} />
      <BtwCards
        tabKey={tabKey}
        onUse={(text) => {
          setDraft(draft.trim() ? `${draft.trimEnd()}\n\n${text}` : text);
          boxRef.current?.focus();
        }}
      />
      {prefixes.goal && (
        // The goal the chat works toward (`/goal`): said above the box, with a way to drop it.
        <p className="mb-1.5 flex items-center gap-1.5 px-0.5 text-[11px] text-[var(--cf-text-muted)]">
          <Target size={10} className="shrink-0 text-[var(--cf-accent)]" />
          <span className="min-w-0 flex-1 truncate" title={prefixes.goal.text}>
            {prefixes.goal.check ? t("chat.goal.bannerCheck", { goal: prefixes.goal.text, command: prefixes.goal.check }) : t("chat.goal.banner", { goal: prefixes.goal.text })}
          </span>
          <button
            type="button"
            onClick={prefixes.clearGoal}
            title={t("chat.goal.clear")}
            aria-label={t("chat.goal.clear")}
            className="shrink-0 rounded p-0.5 hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
          >
            <X size={10} />
          </button>
        </p>
      )}
      <QueuedMessages queue={queue} />
      <HdpTurnBanner conversationId={conversationId} sending={props.sending} />
      {props.sending && <BackgroundDock runId={props.runId ?? null} onRestart={props.onRestartTurn} />}
      {pasted.card}
      <SecretBox conversationId={conversationId} boxRef={boxRef} />
      {textMenu.menu}
      {pinsOpen && <PinContextDialog scope={pinScope} onClose={() => setPinsOpen(false)} />}
      <div
        ref={composerRef}
        // Where a file dragged from the explorer lands (`FileTree`'s pointer drag looks for this).
        data-cf-chat-drop
        onPointerEnter={() => setTreeOver(true)}
        onPointerLeave={() => setTreeOver(false)}
        className={`flex flex-col gap-1.5 rounded-xl border bg-[var(--cf-surface-raised)] p-1.5 focus-within:border-[color-mix(in_oklab,var(--cf-accent)_45%,var(--cf-border))] ${
          dropOver || (treeDragging && treeOver) || shellMode ? "border-[var(--cf-accent)]" : "border-[var(--cf-border)]"
        }`}
      >
        {/* What the chat keeps in mind on every turn, above what goes with this message only. */}
        <PinnedChips scope={pinScope} onOpen={() => setPinsOpen(true)} />
        <AttachmentBar files={staged} numbered canSeeImages={readsImages} providerLabel={providerLabel} onRemove={markers.removeStaged} />
        {skill && <SkillChip name={skill.name} onRemove={() => setSkill(null)} />}
        {shellMode && (
          // `!` / `&` mode: where it runs (a chip, or a menu when the chat spans several repositories)
          // and what Enter does here.
          <div className="flex min-w-0 items-center gap-1.5 px-1 text-[11px] text-[var(--cf-text-muted)]">
            <span className="shrink-0 rounded-md bg-[color-mix(in_oklab,var(--cf-accent)_16%,transparent)] px-1.5 py-0.5 font-mono font-semibold text-[var(--cf-accent)]">
              {prefixes.prefix === "&" ? t("chat.shell.modeBackground") : t("chat.shell.mode")}
            </span>
            <span className="shrink-0">{t("chat.shell.in")}</span>
            {(props.repos ?? NO_REPOS).length > 1 ? (
              // Sized to the names, not the row: the hint on the right has to fit beside it.
              <div className="w-[180px] min-w-0 shrink">
                <Select
                  size="sm"
                  value={prefixes.repo?.id ?? ""}
                  onChange={prefixes.chooseRepo}
                  options={(props.repos ?? NO_REPOS).map((r) => ({ value: r.id, label: r.name }))}
                  ariaLabel={t("chat.shell.repo")}
                />
              </div>
            ) : (
              <span className="truncate font-medium text-[var(--cf-text)]">{prefixes.repo?.name ?? t("chat.runCodeNoRepo")}</span>
            )}
            <span className="flex-1" />
            <span className="hidden truncate sm:inline">{prefixes.prefix === "&" ? t("chat.shell.hintBackground") : t("chat.shell.hint")}</span>
          </div>
        )}
        <div className="relative flex flex-col">
          <GhostOverlay boxRef={boxRef} text={draft} ghost={completion.ghost} />
          {/* With a marker in the text the layer draws it, in colour, and the box only its caret. */}
          <MarkerOverlay boxRef={boxRef} text={draft} staged={staged.length} />
          <textarea
            ref={boxRef}
            data-ai-input="inline"
            {...NO_WRITING_SUGGESTIONS}
            {...mentions.inputProps}
            value={draft}
            rows={1}
            onChange={(e) => markers.edit(e.target.value, e.target.selectionStart)}
            onSelect={(e) => setCaret(markers.snap(e.currentTarget))}
            onPaste={onPaste}
            onContextMenu={textMenu.onField}
            onKeyDown={onKeyDown}
            // The text box's own keys — ⇧Tab is plan mode (`chat.planModeComposer`).
            data-shortcut-scope="chat.composer"
            placeholder={sending ? t("chat.queuePlaceholder") : planMode ? t(props.guideMode ? "assistant.mode.guidePlaceholder" : "assistant.planPlaceholder") : askLabel}
            aria-label={askLabel}
            className={`relative max-h-[180px] w-full resize-none bg-transparent px-1.5 py-1 text-[13px] leading-relaxed outline-none placeholder:text-[var(--cf-text-muted)] ${
              hasMarkers(draft, staged.length) ? "text-transparent caret-[var(--cf-text)]" : ""
            } ${shellMode ? "font-mono" : ""}`}
          />
        </div>
        {/* Inside the box: what acts on this message — add to it, dictate it, send it. */}
        {dictating ? (
          <div className="flex items-center gap-1.5 px-0.5">
            <DictationBar />
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-1.5 px-0.5">
            {/* What you add to the message, each on its own button. Attaching is always offered: every
                engine can read a file it is given the path to; the title says when it reads rather
                than sees. */}
            <ComposerAction
              icon={Paperclip}
              label={readsImages ? t("chat.attach") : t("chat.attachTextOnly", { provider: providerLabel })}
              onClick={() => void attachFiles()}
            />
            <ComposerAction icon={Pin} label={t("chatPins.menu")} hint={t("chatPins.menuHint")} onClick={() => setPinsOpen(true)} />
            {workspaceId && <PromptsButton workspaceId={workspaceId} draft={draft} onUse={insertPrompt} />}
            <McpMenu
              round
              provider={provider}
              scope={{ accountId: account ?? "system", workspaceId, projectId, conversationId: projectId ? null : persisted ? conversationId : null }}
              held={props.mcpHeld}
            />
            {/* Every command and prefix of this chat, for whoever has not learnt them yet. */}
            <ComposerCommandsHelp surface={surface} onInsert={(text) => insertAtStart(text)} />
            <span className="flex-1" />
            {sending ? (
              <>
                {/* Only while there is something to queue — Enter does the same — and beside Stop,
                    never instead of it: both stay live for the whole turn. */}
                {draft.trim() && (
                  <button
                    type="button"
                    onClick={() => submit()}
                    title={t("chat.queueAdd")}
                    aria-label={t("chat.queueAdd")}
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-[var(--cf-border)] text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
                  >
                    <ListPlus size={13} />
                  </button>
                )}
                {props.ops.pause && !cancelling && (
                  <button
                    type="button"
                    onClick={() => ops.current.pause?.()}
                    title={t("chat.pause.hint")}
                    className="flex shrink-0 items-center gap-1 rounded-lg border border-[var(--cf-border)] px-2 py-0.5 text-[11px] text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
                  >
                    <Pause size={9} className="fill-current" />
                    {t("chat.pause.button")}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => ops.current.stop()}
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
                  type="button"
                  onClick={() => submit()}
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
    </>
  );
}
