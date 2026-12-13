import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { openPath, openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { homeDir } from "@tauri-apps/api/path";
import "@xterm/xterm/css/xterm.css";
import {
  Check,
  ClipboardPaste,
  Copy,
  Eraser,
  FileDown,
  FolderPlus,
  RotateCcw,
  Search,
  SquareArrowOutUpRight,
  TextSelect,
  TriangleAlert,
  X,
} from "lucide-react";
import { resizeTerminal, terminalPathKinds, writeTerminal } from "../../lib/tauri/commands";
import { apiSaveFile } from "../../lib/tauri/apiCommands";
import { readClipboardText, writeClipboardText } from "../../lib/clipboard";
import { edgeMoving, whenEdgeSettles } from "../../lib/useEdgeSlide";
import { elementAtDropPoint } from "../../lib/useImageDrop";
import { definitionProject, openDefinitionTarget } from "../../lib/goToDefinition";
import { relativeInside } from "../../lib/folderPath";
import { registerTerminalSink, useTerminalStore } from "../../state/terminalStore";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { isAppChord } from "../../lib/editorKeybindings";
import { isModClick } from "../../lib/keys";
import { ensureTerminalPrefsLoaded, terminalFontFamily, useTerminalPrefsStore, type TerminalPrefs } from "../../state/terminalPrefsStore";
import { useFontStore } from "../../state/fontStore";
import { notify } from "../../state/notificationStore";
import { terminalOpenAction } from "../../state/terminalAgentStore";
import { useUiStore } from "../../state/uiStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { pushSuccessToast } from "../../state/toastStore";
import { openInCodeFlow } from "../../lib/webPreview";
import { AiSparkles } from "../common/AiGlyph";
import { findFileRefs, quotePath, resolveRef } from "./fileLinks";
import { useRepoSummaryStore } from "../../state/repoSummaryStore";
import { installShellIntegration, type FinishedCommand, type ShellIntegration } from "./shellIntegration";
import { formatDuration } from "./shellMarks";
import { useActiveScheme, useThemeStore } from "../../state/themeStore";
import { useGlassStore } from "../../state/glassStore";
import { GLASS_TERMINAL_CONTRAST, terminalTheme } from "../../lib/terminalTheme";
import { TypedLineBuffer } from "../../lib/remote/typedLines";
import { currentPlatform, isMac } from "../../lib/platform";
import { pushErrorToast } from "../../state/toastStore";
import { useT } from "../../state/languageStore";
import { ContextMenu } from "../common/ContextMenu";
import { TerminalSearch } from "./TerminalSearch";
import { bufferText } from "./bufferText";
import { KEPT_LINES } from "../../state/terminalRestore";
import { useSaving } from "../../state/powerSaveStore";
import { reportError } from "../../lib/diagnostics";

/** Shorter than one row and there is nothing meaningful to fit to — see `fitAndReport`. */
const MIN_FIT_PX = 8;

/**
 * How many times a pane will try to get a WebGL context back before settling for the DOM renderer.
 *
 * A lost context is usually transient — a GPU process restart, a driver reset, waking from sleep —
 * and the DOM renderer is many times slower, so giving up on the first loss is expensive. But a
 * webview that will never grant one (software rendering, a driver blocklist) must not be asked
 * forever, hence a budget rather than a loop.
 */
const WEBGL_RETRIES = 3;
/** Multiplied by the attempt number: a context lost mid-restart cannot be reacquired in the same
 * frame, so asking immediately only burns the budget. */
const WEBGL_RETRY_MS = 400;

/**
 * How many hidden panes keep their GPU renderer, and for how long.
 *
 * Building one is the slow part of showing a pane — shaders linked, a glyph atlas uploaded, each a
 * wait on WebView2's GPU process, tens to hundreds of milliseconds on Windows — and it used to be
 * paid on *every* tab switch, because the renderer was disposed the moment a pane was hidden. The
 * few most recently hidden panes now hold on to theirs, so flipping between the tabs somebody is
 * actually using costs a repaint. Bounded both ways, for the reason the renderer is disposed at all:
 * each one is a WebGL context (the webview caps them at ~16) and a canvas the pane's size.
 */
const WEBGL_KEEP_HIDDEN = 3;
const WEBGL_KEEP_MS = 60_000;

/** Hidden panes' renderers, oldest first, each with what hands it back. */
const parkedWebgl = new Map<object, { release: () => void; timer: number }>();

function unparkWebgl(owner: object): void {
  const entry = parkedWebgl.get(owner);
  if (!entry) return;
  window.clearTimeout(entry.timer);
  parkedWebgl.delete(owner);
}

function parkWebgl(owner: object, release: () => void): void {
  unparkWebgl(owner);
  const timer = window.setTimeout(() => {
    parkedWebgl.delete(owner);
    release();
  }, WEBGL_KEEP_MS);
  parkedWebgl.set(owner, { release, timer });
  while (parkedWebgl.size > WEBGL_KEEP_HIDDEN) {
    const [oldest, entry] = parkedWebgl.entries().next().value as [object, { release: () => void; timer: number }];
    window.clearTimeout(entry.timer);
    parkedWebgl.delete(oldest);
    entry.release();
  }
}

/**
 * A GPU renderer that took this long to build is worse than none.
 *
 * On some Windows machines (a stalled GPU process, a software-only driver) every WebGL call that
 * waits for an answer — linking the shaders, the first upload — held the webview's thread for tens
 * of seconds: switching a container to Registro or Terminal froze the whole window for 14–47 s
 * (user log, 2026-11-03: long tasks with nothing but a terminal pane being shown). Past this, the
 * pane drops to the DOM renderer, and so does every pane after it for a day.
 */
const WEBGL_SLOW_MS = 800;
const WEBGL_SLOW_KEY = "cf.terminal.webglSlowUntil";
const WEBGL_SLOW_FOR_MS = 24 * 60 * 60 * 1000;
let webglSlow = (() => {
  try {
    return Number(localStorage.getItem(WEBGL_SLOW_KEY) ?? 0) > Date.now();
  } catch {
    return false;
  }
})();
function markWebglSlow(ms: number): void {
  if (webglSlow) return;
  webglSlow = true;
  try {
    localStorage.setItem(WEBGL_SLOW_KEY, String(Date.now() + WEBGL_SLOW_FOR_MS));
  } catch {
    // No storage: this session alone draws without the GPU.
  }
  reportError("slow", `terminal WebGL took ${Math.round(ms)} ms to build — terminals use the DOM renderer for a day`);
}

/**
 * How often a pane nobody can see takes in what its shell printed.
 *
 * An agent CLI redraws its whole screen many times a second (spinner, status line), and each chunk
 * written to a hidden pane is parsed on the window's one thread — in competition with the click that
 * opens a new terminal, the tab switch, the typing in the pane on screen. Several agents in hidden
 * tabs made a `+` feel stuck (user reports, 2026-12-02 — worst on Windows). A hidden pane therefore
 * collects its output and writes it in one go a few times a second; the moment it is shown, whatever
 * it holds is written first. Nothing is dropped — the buffer, the marks and the "long command
 * finished" notification all still see every byte, at most this much later.
 */
const HIDDEN_FLUSH_MS = 200;
/** Written right away past this much, so a flood in a hidden pane never piles up unbounded. */
const HIDDEN_FLUSH_BYTES = 256 * 1024;

/** Where a file reference's look-ups are cached, so hovering the same build log again asks nothing. */
const pathKindCache = new Map<string, number>();
let home: string | null = null;
void homeDir()
  .then((dir) => (home = dir))
  .catch(() => {});

/**
 * A ⌘-clicked file reference: a file of the repository on screen opens in the editor at its line; a
 * file anywhere else opens in the program the system has for it; a folder opens in the file manager.
 */
function openFileRef(path: string, isDir: boolean, line?: number, column?: number): void {
  const fail = (e: unknown) => pushErrorToast(String(e));
  if (isDir) {
    void openPath(path).catch(fail);
    return;
  }
  const project = definitionProject();
  const rel = project ? relativeInside(project.local_path, path) : null;
  if (!rel) {
    // Shown in the file manager, never opened: opening a `.sh` or an `.exe` would run it.
    void revealItemInDir(path).catch(fail);
    return;
  }
  useUiStore.getState().setActiveView("editor");
  // The editor may only now be mounting; give it two frames to register before falling back.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      // Revealed rather than opened: opening a `.sh` or an `.exe` would run it.
      if (!openDefinitionTarget(rel, line ?? 1, column)) void revealItemInDir(path).catch(fail);
    }),
  );
}

/** The xterm options a preference sets — applied at construction and whenever it changes.
 *  `codeFontId` is the app-wide code face (Apariencia › Fuentes): it leads the stack unless the
 *  terminal has a font of its own — see `terminalFontFamily`. */
function prefOptions(prefs: TerminalPrefs, codeFontId: string) {
  return {
    fontFamily: terminalFontFamily(prefs.fontFamily, codeFontId),
    fontSize: prefs.fontSize,
    lineHeight: prefs.lineHeight,
    cursorStyle: prefs.cursorStyle,
    scrollback: prefs.scrollback,
  } as const;
}

/** How long the "Copied" badge sits in the corner of the pane. Long enough to be read out of the
 *  corner of the eye while dragging a second selection, short enough never to be in the way. */
const COPIED_BADGE_MS = 1200;

/**
 * The keys a shell keeps for itself even when the app binds the same chord somewhere around it.
 *
 * Ctrl with a letter is a control character to a shell — ^C interrupts, ^W deletes a word, ^R
 * searches the history, ^A/^E move along the line, ^K/^U kill, ^L clears, ^D ends input — and the
 * punctuation ones are ^[ (Escape), ^\ (quit), ^] and ^_ (undo). Alt with a letter is readline's
 * meta keys (word moves, case changes) on Windows and Linux; on macOS ⌥ types characters, which xterm
 * already leaves alone. Everything else bound in the app — Ctrl+J, Ctrl+P, Ctrl+`, Ctrl+Shift+…,
 * Alt+digit, the F-keys — is the app's, which is what VS Code's terminal does too
 * (`commandsToSkipShell`).
 *
 * B, J, N, O, P and S are deliberately absent: ^B/^F/^N/^P have the arrows, ^O and ^S are rarely
 * reached for, and the app's ⌘B / ⌘J / ⌘N / ⌘O / ⌘P / ⌘S are the keys people press with the caret
 * in a terminal (Ctrl+J toggling the dock is a row of the spec). F is the terminal's own find.
 */
const SHELL_CONTROL_LETTERS = new Set("ACDEGHIKLRTUVWYZ".split(""));
const SHELL_CONTROL_SYMBOLS = new Set(["[", "]", "\\", "_", "@"]);
const SHELL_CONTROL_NAMED = new Set(["Backspace", "Delete", "ArrowLeft", "ArrowRight", "Home", "End"]);

/** Whether a keystroke is one of the shell's own (`SHELL_CONTROL_*`), whatever the app binds. */
function isShellKey(event: KeyboardEvent): boolean {
  const mac = isMac();
  const letter = /^Key([A-Z])$/.exec(event.code)?.[1] ?? null;
  // The literal Control key — on macOS that is ⌃, never ⌘.
  if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    if (letter) return SHELL_CONTROL_LETTERS.has(letter);
    if (SHELL_CONTROL_SYMBOLS.has(event.key)) return true;
    return SHELL_CONTROL_NAMED.has(event.key);
  }
  if (!mac && event.altKey && !event.ctrlKey && !event.metaKey) {
    if (letter) return true;
    return event.key === "Backspace" || event.key === "." || event.key === "ArrowLeft" || event.key === "ArrowRight";
  }
  return false;
}

/**
 * What xterm does with the keys that reach it.
 *
 * The terminal's own commands — copy, paste, find, clear, zoom, split, close… — never get here: they
 * are `terminal`-scoped in the shortcut registry (`shortcutCatalog/editor`), and the dispatcher takes
 * them in the capture phase, ahead of xterm, with the handlers `TerminalPane` registers. What is left
 * for this handler is the rest of the app.
 *
 * xterm turns a Ctrl chord into a control character and *cancels* the event, so on Windows Ctrl+J,
 * Ctrl+P or Ctrl+` with the caret in a shell reached the shell and never the app. Returning `false`
 * for a chord the app binds in the scopes around the pane makes xterm stand aside without cancelling
 * it, and the dispatcher's bubble phase gets it like any other key. The shell keeps its own control
 * keys (`isShellKey`), however the app is bound.
 *
 * One handler per terminal: xterm takes one, and a second would replace this one.
 */
function letAppChordsThrough(term: Terminal) {
  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== "keydown") return true;
    if (isShellKey(event)) return true;
    // A `terminal`-scoped command that reached here declined the key (⌘C with nothing selected): it
    // is the shell's again, the way it always was.
    return !isAppChord(event, { skipScopes: ["terminal"] });
  });
}

/** One xterm.js instance attached to an *already-open* backend pty session (creation/closing is
 * owned by `terminalStore`, which also owns the app's single `terminal:output` listener — this
 * pane registers a writer with it rather than subscribing itself) — it mounts once for the
 * lifetime of that session and is only ever hidden via CSS (`visible=false`) while a different
 * pane/project is shown, never unmounted, so scrollback and the shell process both survive
 * switching away. */
export function TerminalPane({
  sessionId,
  visible,
  replay,
  backlog,
  readOnly = false,
  quietExit = false,
  onCommand,
  onClose,
  closeLabel,
  autoFocus = false,
  textRef,
  dock,
}: {
  sessionId: string;
  visible: boolean;
  /**
   * Output to write into the terminal before it is wired to the pty — the agent console's bench
   * replaying what this terminal printed in an earlier run of the app.
   *
   * Written raw, escape sequences and all, because that is what it is: a verbatim copy of the
   * bytes the shell sent, so colour, cursor moves and progress bars redraw exactly as they did.
   *
   * Read once, at mount. It is history, and history does not update — a prop that changed later
   * would replay a second copy over a live session. Which is also why it is *not* in the effect's
   * dependency list: the terminal is rebuilt when `sessionId` changes and at no other time.
   */
  replay?: string;
  /**
   * History kept somewhere else, fetched when the pane mounts — a service's console, whose output
   * the supervisor records from the first byte whether or not a pane was open to see it.
   *
   * The pane attaches to the live session *first* and holds what arrives, then writes the history,
   * then releases what it held — skipping every live chunk numbered at or below `seq`, which the
   * history already contains. That order is the whole trick: attaching after the fetch would lose
   * whatever the process printed during the round trip, and not numbering the chunks would print
   * the overlap twice.
   *
   * Read once, at mount, like `replay`.
   */
  backlog?: () => Promise<{ text: string; seq: number }>;
  /**
   * A pane showing what a process *printed*, with no process behind it any more — a stopped
   * service's last run. Nothing typed goes anywhere, nothing is resized, no live output is routed
   * to it, and the cursor is hidden so the pane does not look like it is waiting for input.
   */
  readOnly?: boolean;
  /** Leaves out the `[process exited]` line. For a pane whose owner says so better elsewhere — a
   *  service's console, whose header already reads "exited with code 1". */
  quietExit?: boolean;
  /**
   * Called with each whole line the user typed and submitted, for the panes that keep a history.
   *
   * Opt-in, and only ever a *copy* of what already went to the pty — the write below is unchanged
   * whether or not anyone is listening, so a local shell behaves exactly as it always did.
   */
  onCommand?: (line: string) => void;
  /**
   * What the right-click menu's close entry does, and whether it is there at all.
   *
   * Left to the parent because "close this terminal" means something different in each of the three
   * places a pane is mounted — a tab in the repository dock, one tile of an agent bench, a session
   * tab in the Remote workspace — and none of that is this component's business. A pane with no
   * `onClose` simply gets a menu of copy and paste.
   */
  onClose?: () => void;
  /** Overrides the close entry's wording, for a surface where closing is not what it is called —
   *  the bench, where removing a tile deletes the terminal rather than putting it away. */
  closeLabel?: string;
  /** Takes the keyboard as soon as the terminal exists — for a dialog whose only job is this
   *  shell, like signing an AI account in. Read once, at mount. */
  autoFocus?: boolean;
  /**
   * Given a reader of everything the pane holds — scrollback and screen, as plain text (see
   * `bufferText`) — while the terminal exists, and `null` once it is gone. For an owner that offers to
   * copy, save or analyse the whole of it: a container's log, where what is on screen is the answer.
   */
  textRef?: { current: (() => string) | null };
  /**
   * What only a pane in the repository dock has: a folder to resolve file links against and open
   * "here" in, a restart, a way to the assistant, typing into a whole split, and somewhere to report
   * the folder the shell moved to and a long command that finished. The bench, the Remote workspace
   * and a service's console mount the pane without it and keep the plain menu.
   */
  dock?: {
    /** The folder the shell started in — file links resolve against it until the shell says where
     *  it is now. */
    cwd: string;
    title: string;
    projectId: string;
    onCwd: (cwd: string) => void;
    onRestart: () => void;
    onNewHere: (cwd: string) => void;
    onAskAi: (text: string) => void;
    /**
     * The agent whose worktree this shell is standing in, by the folder it is in *now* — `null`
     * when it is not in one. Asked as the menu opens rather than held as a prop: the shell moves
     * (`OSC 7`), and a label naming the task the pane was opened in would go on naming it three
     * `cd`s later.
     */
    agentHere?: (cwd: string) => { id: string; title: string } | null;
    /** Sends a command and its output to that agent as its next turn. */
    onSendToAgent?: (taskId: string, body: { command: string | null; exit: number | null; output: string }) => void;
    /** The other sessions typing should reach too — empty unless the split broadcasts. Read on
     *  every keystroke, so it is a function rather than a prop that would rebuild the terminal. */
    broadcastTo: () => string[];
  };
}) {
  const t = useT();
  // The scheme on screen, so a shell wears the same colours as the editor — and, in a see-through
  // window, the same glass (`terminalTheme`).
  const scheme = useActiveScheme();
  const glass = useGlassStore((s) => s.enabled);
  const noGpu = useSaving(3);
  const containerRef = useRef<HTMLDivElement>(null);
  const onCommandRef = useRef(onCommand);
  onCommandRef.current = onCommand;
  // Captured at first render and never updated, so a parent re-rendering with a longer transcript
  // (the store reloaded, say) cannot make this pane replay it again over a live shell.
  const replayRef = useRef(replay);
  const backlogRef = useRef(backlog);
  const readOnlyRef = useRef(readOnly);
  const quietExitRef = useRef(quietExit);
  const autoFocusRef = useRef(autoFocus);
  const textRefRef = useRef(textRef);
  textRefRef.current = textRef;
  const dockRef = useRef(dock);
  dockRef.current = dock;
  /** The folder the shell last said it is in, for links and "new terminal here". */
  const cwdRef = useRef<string | null>(null);
  const shellRef = useRef<ShellIntegration | null>(null);
  const exitedRef = useRef(false);
  const prefs = useTerminalPrefsStore((s) => s.prefs);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const codeFontId = useFontStore((s) => s.codeFontId);
  const codeFontRef = useRef(codeFontId);
  codeFontRef.current = codeFontId;
  /** Which preferences xterm is wearing, like `themedAs` for the scheme. */
  const prefsAs = useRef<string | null>(null);
  /** Whether a drag from the explorer or the desktop is over this pane, for the ring. */
  const [dropOver, setDropOver] = useState(false);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  /** Writes out what a hidden pane has been holding — see `HIDDEN_FLUSH_MS`. */
  const flushHiddenRef = useRef<(() => void) | null>(null);
  /** Whether the GPU renderer has been built once — the first build waits for a painted frame. */
  const webglOnceRef = useRef(false);
  /** The GPU renderer this pane holds — kept a while after it is hidden, see `WEBGL_KEEP_HIDDEN`. */
  const webglRef = useRef<{ addon: WebglAddon; key: string } | null>(null);
  /** Bumped when a reused renderer loses its context on screen, so the effect builds a new one. */
  const [webglEpoch, setWebglEpoch] = useState(0);
  /** The size the pty was last told about, so an unchanged fit costs nothing. See `fitAndReport`. */
  const reportedRef = useRef<{ cols: number; rows: number }>({ cols: 0, rows: 0 });
  // Read by the terminal-construction effect, which deliberately does not depend on `visible` —
  // a visibility change must not tear down a live shell.
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  /** Which scheme (and glass) the xterm instance is actually painted in, so a pane can tell whether it
   *  slept through a change. Seeded by the construction effect below. */
  const themedAs = useRef<string | null>(null);

  /** Whether the "Copied" badge is showing. */
  const [copied, setCopied] = useState(false);
  /** The last command the shell marked as finished — its line and its exit code. */
  const lastDoneRef = useRef<FinishedCommand | null>(null);
  /** The open right-click menu and where it goes. `hasSelection` is sampled when the menu opens
   *  rather than read during render, because it lives in xterm, not in React. */
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    hasSelection: boolean;
    selection: string;
    /** The agent whose worktree this shell is in, sampled as the menu opens — see `dock.agentHere`. */
    agent: { id: string; title: string } | null;
    lastDone: FinishedCommand | null;
    /** What the last finished command printed — `null` for a shell that marks no commands. */
    lastOutput: string | null;
  } | null>(null);
  /**
   * Which renderer this pane ended up on. `null` until the attach below has run.
   *
   * Surfaced because the fallback used to be completely silent: a webview that refuses a WebGL
   * context drops the pane onto xterm's DOM renderer, which rebuilds a `<div>` per row and a
   * `<span>` per style run on every frame, and the only symptom is that the terminal feels slow.
   * Nothing said why, and nothing could be reported back. It is drawn only when it is `"dom"` —
   * the fast path is the expected one and does not deserve a badge.
   */
  const [renderer, setRenderer] = useState<"webgl" | "dom" | null>(null);
  const badgeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The scrollback search, built with the terminal. */
  const searchRef = useRef<SearchAddon | null>(null);
  /** Whether the find box is open; `findFocus` is bumped by every ⌘F, to take the focus back to it. */
  const [findOpen, setFindOpen] = useState(false);
  const [findFocus, setFindFocus] = useState(0);
  const dark = useThemeStore((s) => s.resolved === "dark");
  const openFind = useCallback(() => {
    setFindOpen(true);
    setFindFocus((n) => n + 1);
  }, []);
  const closeFind = useCallback(() => {
    setFindOpen(false);
    termRef.current?.focus();
  }, []);

  /**
   * Flashes the badge.
   *
   * Restarted rather than queued: copying twice in a row is one badge that stays a moment longer,
   * not two overlapping ones. Cleared on unmount by the construction effect's teardown, so a pane
   * closed inside the window cannot call `setCopied` on a gone component.
   */
  const flashCopied = useCallback(() => {
    setCopied(true);
    if (badgeTimer.current) clearTimeout(badgeTimer.current);
    badgeTimer.current = setTimeout(() => setCopied(false), COPIED_BADGE_MS);
  }, []);

  /**
   * The pane's one copy. Returns whether there was a selection to take — the keyboard handler needs
   * to know, so that ⌘C over nothing stays SIGINT's business rather than being swallowed.
   *
   * Stable across renders (it reads the terminal through a ref), which is what lets the construction
   * effect hand it to xterm once and keep depending on `sessionId` alone.
   */
  const copySelection = useCallback((): boolean => {
    const term = termRef.current;
    const selection = term?.getSelection();
    if (!selection) return false;
    void writeClipboardText(selection)
      .then(() => {
        flashCopied();
        // **The highlight is cleared once it is on the clipboard**, which is what makes the wash
        // above readable as an event rather than as state. Copy-on-select means a selection is
        // consumed the instant it is finished, so leaving it lit would put a permanent blue block
        // over the output for the rest of the session — you would be looking at where you dragged
        // an hour ago. Clearing it also disambiguates the badge: the flash says "taken", and the
        // highlight going away is the same sentence said twice.
        //
        // Inside `then`, not before it: a clipboard write that fails must leave the selection
        // standing, or the text would be gone from the screen *and* absent from the clipboard.
        term?.clearSelection();
      })
      .catch((e: unknown) => pushErrorToast(String(e)));
    return true;
  }, [flashCopied]);

  /** Paste writes to the pty directly instead of going through xterm, because the pty is where typed
   *  input goes: `term.paste()` would echo locally and hand the shell a line it never saw typed. */
  const pasteClipboard = useCallback(() => {
    if (readOnlyRef.current) return;
    void readClipboardText()
      .then((text) => {
        if (text) return writeTerminal(sessionId, text);
      })
      .catch((e: unknown) => pushErrorToast(String(e)));
  }, [sessionId]);

  /**
   * A command that ran at least the configured while and finished where nobody was looking — the
   * pane hidden, the window in the background — is worth a notification. Dock panes only: a bench
   * tile or a service's console has its own way of saying it stopped.
   */
  const notifyIfUnwatched = useCallback((done: { command: string | null; exit: number | null; ms: number }) => {
    const owner = dockRef.current;
    const prefs = prefsRef.current;
    if (!owner || !prefs.notifyLong || done.ms < prefs.notifyAfterSec * 1000) return;
    if (visibleRef.current && !document.hidden && document.hasFocus()) return;
    const failed = done.exit !== null && done.exit !== 0;
    notify({
      source: "terminal",
      workspaceId: useWorkspaceStore.getState().workspaceOfProject(owner.projectId),
      target: { projectId: owner.projectId },
      // The dock is no view a target can name: the button brings this very shell back.
      actions: [terminalOpenAction(owner.projectId, sessionId)],
      titleKey: failed ? "notifications.terminalFailed" : "notifications.terminalDone",
      params: { name: owner.title, time: formatDuration(done.ms), code: done.exit ?? "?" },
      status: failed ? "error" : "success",
      detail: done.command ? (done.command.length > 120 ? `${done.command.slice(0, 120)}…` : done.command) : undefined,
    });
  }, [sessionId]);

  /** Everything the pane holds, as text — what "Save output…" writes and the restore keeps. */
  const allText = useCallback(() => (termRef.current ? bufferText(termRef.current.buffer.active) : ""), []);

  const saveOutput = useCallback(async () => {
    const text = allText();
    if (!text.trim()) return;
    const name = `${(dockRef.current?.title || "terminal").replace(/[^\w.-]+/g, "-")}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.txt`;
    try {
      const path = await apiSaveFile(name, text);
      if (path) pushSuccessToast(t("terminal.savedOutput", { path }));
    } catch (e) {
      pushErrorToast(String(e));
    }
  }, [allText, t]);

  const copyText = useCallback(
    (text: string) => {
      void writeClipboardText(text)
        .then(flashCopied)
        .catch((e: unknown) => pushErrorToast(String(e)));
    },
    [flashCopied],
  );

  /**
   * The terminal's keys, from the shortcut registry (`terminal.*` in `shortcutCatalog/editor`).
   *
   * Each one acts only on the pane the key was pressed in: several panes are on screen at once in a
   * split, and a pane that declines (⌘C with nothing selected) must not have its key answered by the
   * pane beside it. Declining hands the key back to the shell.
   */
  const paneRef = useRef<HTMLDivElement>(null);
  const mine = (event: KeyboardEvent) =>
    typeof Node !== "undefined" && event.target instanceof Node && !!paneRef.current?.contains(event.target);
  /** Shows another terminal of the dock and gives it the keyboard — the next or previous tab. */
  const cycleTerminal = (delta: 1 | -1): boolean => {
    const owner = dockRef.current;
    if (!owner) return false;
    const tabs = useTerminalStore.getState().byProject[owner.projectId]?.tabs ?? [];
    if (tabs.length < 2) return false;
    const at = tabs.findIndex((tab) => tab.id === sessionId);
    const next = tabs[(at + delta + tabs.length) % tabs.length];
    useTerminalStore.getState().focus(owner.projectId, next.id);
    // Two frames: the dock shows the pane on the next render, and xterm's textarea cannot take the
    // focus while its pane is still `display: none`.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        document
          .querySelector<HTMLElement>(`[data-terminal-session="${CSS.escape(next.id)}"] .xterm-helper-textarea`)
          ?.focus();
      }),
    );
    return true;
  };
  useShortcutHandlers(
    {
      "terminal.find": (event) => {
        if (!mine(event)) return false;
        openFind();
      },
      "terminal.clear": (event) => {
        if (!mine(event)) return false;
        termRef.current?.clear();
      },
      "terminal.zoomIn": (event) => {
        if (!mine(event)) return false;
        // A `=` that took Shift is the 0 key on the Spanish and German layouts (⇧0), not the zoom
        // key: ⌘⇧0 there used to make the letters bigger.
        if (event.key === "=" && event.shiftKey) return false;
        useTerminalPrefsStore.getState().zoom(1);
      },
      "terminal.zoomOut": (event) => {
        if (!mine(event)) return false;
        useTerminalPrefsStore.getState().zoom(-1);
      },
      "terminal.zoomReset": (event) => {
        if (!mine(event)) return false;
        useTerminalPrefsStore.getState().zoom(0);
      },
      // Only when the shell marks its commands; otherwise the keys stay the shell's.
      "terminal.prevCommand": (event) => mine(event) && (shellRef.current?.jump(-1) ?? false),
      "terminal.nextCommand": (event) => mine(event) && (shellRef.current?.jump(1) ?? false),
      // Nothing selected: ⌘C stays whatever the shell makes of it (on Windows, Ctrl+Shift+C is ^C).
      "terminal.copy": (event) => mine(event) && copySelection(),
      "terminal.paste": (event) => {
        if (!mine(event) || readOnlyRef.current) return false;
        pasteClipboard();
      },
      "terminal.split": (event) => {
        const owner = dockRef.current;
        if (!mine(event) || !owner) return false;
        void useTerminalStore
          .getState()
          .openNew(owner.projectId, cwdRef.current ?? owner.cwd, { split: true })
          .catch((e: unknown) => pushErrorToast(String(e)));
      },
      "terminal.close": (event) => {
        if (!mine(event) || !onClose) return false;
        onClose();
      },
      "terminal.next": (event) => mine(event) && cycleTerminal(1),
      "terminal.prev": (event) => mine(event) && cycleTerminal(-1),
      "terminal.copyLastOutput": (event) => {
        const output = mine(event) ? (shellRef.current?.lastOutput() ?? null) : null;
        if (output === null) return false;
        copyText(output);
      },
      "terminal.askAi": (event) => {
        const owner = dockRef.current;
        if (!mine(event) || !owner) return false;
        // The same ladder as the menu's: the selection, else the last command's output, else the
        // screen's last lines.
        owner.onAskAi(
          termRef.current?.getSelection() ||
            shellRef.current?.lastOutput() ||
            allText().split("\n").slice(-60).join("\n"),
        );
      },
    },
    { root: paneRef },
  );

  /**
   * Paths dropped onto the pane — from the explorer or from the desktop — typed at the prompt,
   * quoted for the shell and separated by spaces, with no Enter: the user finishes the command.
   */
  const typePaths = useCallback(
    (paths: string[]) => {
      if (readOnlyRef.current || exitedRef.current || paths.length === 0) return;
      const windows = currentPlatform() === "windows";
      void writeTerminal(sessionId, `${paths.map((path) => quotePath(path, windows)).join(" ")} `);
      termRef.current?.focus();
    },
    [sessionId],
  );

  // The menu is portalled to `document.body`, and a pane is hidden with a class rather than
  // unmounted — so a pane that goes away with its menu open would leave the menu floating over
  // whatever took its place, pointing at a terminal that is no longer on screen.
  useEffect(() => {
    if (!visible) setMenu(null);
  }, [visible]);

  useEffect(() => {
    if (!containerRef.current) return;

    ensureTerminalPrefsLoaded();
    const term = new Terminal({
      // Font, size, line height, cursor and scrollback are the user's — Settings › Terminal. The
      // default font stack puts Cascadia first among the Windows faces, for the reason given at
      // `DEFAULT_FONT_FAMILY`.
      ...prefOptions(prefsRef.current, codeFontRef.current),
      // An overview ruler beside the scrollbar, where the command marks show as ticks.
      overviewRuler: { width: 8 },
      theme: terminalTheme(scheme, glass),
      minimumContrastRatio: glass ? GLASS_TERMINAL_CONTRAST : 1,
      // Read by the WebGL renderer when it builds its glyph atlas: a cleared ground is only honoured
      // with it on. Kept off outside the glass, where the ground is solid and it would cost for nothing.
      allowTransparency: glass,
      /**
       * Tells xterm it is talking to a ConPTY, on Windows only.
       *
       * ConPTY does not behave like a unix pty: it re-emits whole regions of the screen buffer, and
       * it wraps lines by *writing* the wrap rather than letting the terminal decide. Without this
       * flag xterm treats those re-emissions as new output, which shows up as duplicated prompts
       * and lines that reflow wrongly the moment the pane is resized. `windowsPty` switches on the
       * heuristics xterm ships for exactly this, and is inert on every other platform — which is
       * why it is set from the platform rather than always.
       */
      ...(currentPlatform() === "windows"
        ? ({ windowsPty: { backend: "conpty" } } as const)
        : {}),
      // Only the pane on screen blinks — see the effect below for why that matters when a dozen
      // hidden terminals are still mounted.
      cursorBlink: visibleRef.current && prefsRef.current.cursorBlink,
      // xterm defaults this to `true` on macOS, and that default is wrong for a pane whose
      // right-click opens a Copy menu: selecting a paragraph and then right-clicking it would
      // throw the paragraph away and select the one word under the pointer, so Copy would hand
      // back something the user never highlighted. Off, right-click leaves the selection alone
      // and the menu acts on what is on screen.
      rightClickSelectsWord: false,
      disableStdin: readOnlyRef.current,
      // Search highlights every match through xterm's decoration API, which it still files under
      // "proposed" and refuses without this.
      allowProposedApi: true,
    });
    themedAs.current = `${scheme.id}:${glass}`;
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    const searchAddon = new SearchAddon({ highlightLimit: 2000 });
    term.loadAddon(searchAddon);
    searchRef.current = searchAddon;
    // A URL a command printed is a link: ⌘/Ctrl-click opens it in the browser, and with ⇧ as well
    // inside CodeFlow (`lib/webPreview`) — the dev server's «Local: http://localhost:5173» beside
    // the code. Only http(s) — the addon's own pattern matches nothing else, and the check says so
    // again where it matters, at the moment something is about to be opened.
    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        if (!/^https?:\/\//i.test(uri)) return;
        event.preventDefault();
        if (event.shiftKey) {
          openInCodeFlow(uri);
          return;
        }
        void openUrl(uri).catch((e: unknown) => pushErrorToast(String(e)));
      }),
    );
    // Unicode 11 widths: emoji and the wide East Asian characters take the two cells the shell
    // counted for them, so a prompt carrying one does not leave the cursor a column off.
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11";
    // File references a command printed — `src/a.ts:12:3`, a stack frame, a Python traceback — are
    // links too, for the dock's panes: ⌘/Ctrl-click opens the file at that line. Each candidate is
    // looked up before it is drawn as a link (`terminalPathKinds`), so text that merely looks like a
    // path is never one.
    const linkDisposable = dockRef.current
      ? term.registerLinkProvider({
          provideLinks: (y, callback) => {
            const text = term.buffer.active.getLine(y - 1)?.translateToString(true) ?? "";
            const refs = findFileRefs(text).slice(0, 12);
            const base = cwdRef.current ?? dockRef.current?.cwd ?? "";
            if (refs.length === 0 || !base) return callback(undefined);
            const paths = refs.map((ref) => resolveRef(ref.path, base, home ?? ""));
            const unknown = paths.filter((path) => !pathKindCache.has(path));
            void (unknown.length ? terminalPathKinds(unknown) : Promise.resolve([] as number[]))
              .then((kinds) => {
                unknown.forEach((path, at) => pathKindCache.set(path, kinds[at] ?? 0));
                if (pathKindCache.size > 2000) pathKindCache.clear();
                const links = refs.flatMap((ref, at) => {
                  const kind = pathKindCache.get(paths[at]) ?? 0;
                  if (!kind) return [];
                  return [
                    {
                      range: { start: { x: ref.start + 1, y }, end: { x: ref.end, y } },
                      text: text.slice(ref.start, ref.end),
                      decorations: { pointerCursor: true, underline: true },
                      activate: (event: MouseEvent) => {
                        if (!isModClick(event)) return;
                        openFileRef(paths[at], kind === 2, ref.line, ref.column);
                      },
                    },
                  ];
                });
                callback(links.length ? links : undefined);
              })
              .catch(() => callback(undefined));
          },
        })
      : null;
    term.open(containerRef.current);
    termRef.current = term;
    fitRef.current = fitAddon;
    prefsAs.current = JSON.stringify([prefsRef.current, codeFontRef.current]);
    const textSink = textRefRef.current;
    // Only the end: the restore snapshot keeps `KEPT_LINES` of it.
    const readText = () => bufferText(term.buffer.active, KEPT_LINES);
    if (textSink) textSink.current = readText;
    if (autoFocusRef.current) term.focus();
    letAppChordsThrough(term);

    // The shell integration's marks: a coloured bar at each prompt, the folder the shell is in, and a
    // notification for a long command that finished out of sight. Installed on every pane — a shell
    // without the integration never prints a mark, and then this does nothing.
    shellRef.current = installShellIntegration(term, {
      onCwd: (cwd) => {
        cwdRef.current = cwd;
        dockRef.current?.onCwd(cwd);
      },
      onFinished: (done) => {
        // Kept for the menu: «send to the agent» states the command and its exit code, and both are
        // gone from the screen by the time anyone right-clicks.
        lastDoneRef.current = done;
        notifyIfUnwatched(done);
        // A `git commit` / `git push` typed here moves the numbers beside the repository's row in the
        // projects panel; re-read it now rather than on the panel's next minute.
        if (cwdRef.current) useRepoSummaryStore.getState().refreshForCwd(cwdRef.current);
      },
      colors: () => {
        const styles = getComputedStyle(document.documentElement);
        return {
          ok: styles.getPropertyValue("--cf-success").trim() || "#3fb950",
          failed: styles.getPropertyValue("--cf-danger").trim() || "#f85149",
        };
      },
    });

    // Before `onData` is wired and before the output listener is attached, so the replay can never
    // interleave with what the live shell is saying — the whole of the past, then the present.
    // Verbatim: the separator marking where an earlier process ended is already inside the
    // transcript, put there by whoever resumed it, so this stays a dumb write.
    if (replayRef.current) term.write(replayRef.current);

    const lines = new TypedLineBuffer();
    const dataDisposable = term.onData((data) => {
      if (readOnlyRef.current) return;
      // A shell that has exited takes Enter as "start it again" — the line under `[process exited]`
      // says so. Anything else typed into a dead pane goes nowhere, as before.
      if (exitedRef.current) {
        if (data === "\r" && dockRef.current) {
          exitedRef.current = false;
          dockRef.current.onRestart();
        }
        return;
      }
      void writeTerminal(sessionId, data);
      // A split typing into all its panes: the same keystrokes, to each of the others.
      for (const other of dockRef.current?.broadcastTo() ?? []) {
        if (other !== sessionId) void writeTerminal(other, data).catch(() => {});
      }
      // After the write, never instead of it: reconstructing the line must not be able to swallow
      // a keystroke. `onCommandRef` rather than the prop, so a parent that re-renders with a new
      // closure doesn't require tearing down the terminal to pick it up.
      const line = lines.push(data);
      if (line) onCommandRef.current?.(line);
    });

    // Synchronous, and no longer a per-pane `terminal:output` subscription: the store owns one
    // listener for the whole app and hands each chunk straight to the session that asked for it.
    // Registering also flushes, in order, whatever the shell printed between being spawned and
    // this — its first pane — mounting; that used to fall in the gap before `await listen(...)`
    // resolved.
    //
    // With a `backlog`, live chunks are held until the history is on screen and then released
    // minus the ones it already contains — see the prop.
    let disposed = false;
    let holding = !!backlogRef.current;
    let floor = 0;
    const held: Array<{ data: string; seq?: number }> = [];
    // Live output, batched while the pane is hidden — see `HIDDEN_FLUSH_MS`. Everything live goes
    // through `out`, so what was held is always written before what arrives after it.
    let hiddenOut = "";
    let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
    const flushHidden = () => {
      if (hiddenTimer) clearTimeout(hiddenTimer);
      hiddenTimer = null;
      if (!hiddenOut || disposed) return;
      const data = hiddenOut;
      hiddenOut = "";
      term.write(data);
    };
    flushHiddenRef.current = flushHidden;
    const out = (data: string) => {
      if (visibleRef.current) {
        if (hiddenOut) flushHidden();
        term.write(data);
        return;
      }
      hiddenOut += data;
      if (hiddenOut.length >= HIDDEN_FLUSH_BYTES) flushHidden();
      else if (!hiddenTimer) hiddenTimer = setTimeout(flushHidden, HIDDEN_FLUSH_MS);
    };
    const deliver = (data: string, seq?: number) => {
      if (seq !== undefined && seq <= floor) return;
      out(data);
    };
    const unregister = readOnlyRef.current
      ? () => {}
      : registerTerminalSink(sessionId, {
          write: (data, seq) => {
            if (holding) held.push({ data, seq });
            else deliver(data, seq);
          },
          exit: () => {
            exitedRef.current = true;
            if (quietExitRef.current) return;
            const line = dockRef.current
              ? `\r\n[process exited] \x1b[2m${t("terminal.exitedRestartHint")}\x1b[0m\r\n`
              : "\r\n[process exited]\r\n";
            // Held like output, so an exit that lands mid-fetch is not printed above the history.
            if (holding) held.push({ data: line });
            else out(line);
          },
        });
    if (backlogRef.current) {
      void backlogRef
        .current()
        .then(({ text, seq }) => {
          if (disposed) return;
          floor = seq;
          if (text) term.write(text);
        })
        .catch(() => {})
        .finally(() => {
          if (disposed) return;
          holding = false;
          for (const chunk of held) deliver(chunk.data, chunk.seq);
          held.length = 0;
          // A record with nothing behind it: no cursor, or it reads as a prompt waiting for input.
          if (readOnlyRef.current) term.write("\x1b[?25l");
        });
    }

    // Measured here, not captured earlier. This used to send `term.cols/rows` read from the
    // synchronous `fit()` above — and that fit ran while the dock was still at the `height: 0`
    // its open animation starts from, so it produced **one row** and told the shell so. The
    // `ResizeObserver` then corrected xterm as the dock grew, but this call landed *later* and
    // re-told the PTY the stale geometry. bash drew its prompt for a terminal one row shorter
    // than the one on screen, which is why the last line sat half under the status bar and why
    // making the dock shrinkable did not finish the job: the misalignment was never in the
    // layout, it was in what the shell had been told about it.
    //
    // The deferral used to come for free from awaiting two `listen()` calls; with the listeners
    // gone it is spelled out. A frame is the right amount of later — it is the first moment the
    // container can have been laid out at a non-zero height.
    const fitFrame = requestAnimationFrame(() => fitAndReport(term, fitAddon));

    /**
     * Copy on select, the way every terminal emulator on a Unix desktop does it: let go of the drag
     * and what you highlighted is on the clipboard.
     *
     * **Bound to mouse-up rather than to xterm's `onSelectionChange`.** That event fires on every
     * cell the pointer crosses, so a drag across ten lines would be a hundred clipboard writes and a
     * hundred badge flashes for one selection. Mouse-up is the moment a selection is finished, and
     * it is also the moment a double-click (word) and a triple-click (line) have made theirs.
     *
     * The pair is deliberately split across two targets. `mousedown` is on the container, in the
     * **capture** phase — so a drag has to have started inside *this* pane, and xterm's own handlers
     * cannot stop it from reaching us. `mouseup` has to be on the document, because a drag that runs
     * off the bottom of a short pane ends over whatever is underneath it, and that selection counts
     * too — but it is attached only for the duration of a drag rather than for the life of the pane.
     * Every terminal ever opened stays mounted, and a dozen hidden panes holding a permanent
     * document listener each is the shape of cost this file spends the rest of its effects avoiding.
     * Re-adding the same function is a no-op, so a mousedown with no mouseup cannot stack them up.
     *
     * The read is deferred by a tick rather than taken inline: xterm finishes the selection in its
     * own `mouseup` listener, and this must not race it. A plain click therefore reads an empty
     * selection and copies nothing — clicking to place focus never touches the clipboard.
     */
    const box = containerRef.current;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const onMouseUp = (event: MouseEvent) => {
      if (event.button !== 0) return;
      document.removeEventListener("mouseup", onMouseUp, true);
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => copySelection(), 0);
    };
    const onMouseDown = (event: MouseEvent) => {
      if (event.button === 0) document.addEventListener("mouseup", onMouseUp, true);
    };
    box.addEventListener("mousedown", onMouseDown, true);

    return () => {
      disposed = true;
      if (hiddenTimer) clearTimeout(hiddenTimer);
      if (flushHiddenRef.current === flushHidden) flushHiddenRef.current = null;
      cancelAnimationFrame(fitFrame);
      box.removeEventListener("mousedown", onMouseDown, true);
      document.removeEventListener("mouseup", onMouseUp, true);
      if (settleTimer) clearTimeout(settleTimer);
      if (badgeTimer.current) clearTimeout(badgeTimer.current);
      dataDisposable.dispose();
      linkDisposable?.dispose();
      shellRef.current?.dispose();
      shellRef.current = null;
      unregister();
      // Identity-checked, like the sink: a pane that replaced this one has already put its own reader.
      if (textSink && textSink.current === readText) textSink.current = null;
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      searchRef.current = null;
    };
  }, [sessionId]);

  /**
   * Repaints the terminal in the scheme on screen — for the pane on screen, and nobody else.
   *
   * Same reasoning as the `cursorBlink` and WebGL effects below, and the same reason it mattered
   * here: no pane is ever unmounted, so a dozen terminals from tabs nobody is looking at were all
   * assigned a new `options.theme` on every light/dark flip. That is not a cheap assignment —
   * xterm rebuilds its colour set and refreshes every row of the buffer, and under the WebGL
   * renderer it throws away the glyph atlas too. All of it ran synchronously inside the theme
   * wipe's `flushSync`, so a long-lived session's worth of hidden terminals was paid for as a
   * freeze before the animation could start, to repaint panes at `display: none`.
   *
   * Keyed on `visible` as well, so a pane that slept through a change is corrected the moment it is
   * shown — before its first frame, since this runs on the same commit that reveals it. `themedAs`
   * is what makes that safe to defer: it records the scheme and glass xterm is actually wearing, so
   * waking is a no-op for a pane that happens to already be right (two flips back to where it
   * started). The glass also switches `allowTransparency`, which the WebGL effect below picks up by
   * building its renderer again — it runs after this one, on the same change.
   */
  useEffect(() => {
    const term = termRef.current;
    const wanted = `${scheme.id}:${glass}`;
    if (!term || !visible || themedAs.current === wanted) return;
    term.options.allowTransparency = glass;
    term.options.theme = terminalTheme(scheme, glass);
    term.options.minimumContrastRatio = glass ? GLASS_TERMINAL_CONTRAST : 1;
    themedAs.current = wanted;
  }, [scheme, glass, visible]);

  /**
   * The cursor blinks in the pane you are looking at, and only there.
   *
   * xterm drives the blink off a timer that schedules a render, and that timer pauses on
   * `document.visibilityState` but knows nothing about `display: none`. Since no pane is ever
   * unmounted, every terminal the user has ever opened was asking for a render twice a second
   * forever, from behind a `hidden` class, on top of whatever the visible one was doing.
   *
   * The visible pane is unchanged: it blinks exactly as before, and switching back to a pane
   * restarts its blink on the spot.
   */
  useEffect(() => {
    if (termRef.current) termRef.current.options.cursorBlink = visible && prefs.cursorBlink;
  }, [visible, prefs.cursorBlink]);

  /**
   * Font, size, line height, cursor and scrollback, put on the pane on screen when they change —
   * and on a hidden one when it is shown, like the scheme: a font option rebuilds xterm's renderer,
   * which a dozen hidden panes should not each pay for at the moment of the change.
   */
  useEffect(() => {
    const term = termRef.current;
    const wanted = JSON.stringify([prefs, codeFontId]);
    if (!term || !visible || prefsAs.current === wanted) return;
    Object.assign(term.options, prefOptions(prefs, codeFontId));
    prefsAs.current = wanted;
    refit();
    repaint();
  }, [prefs, codeFontId, visible]);

  /**
   * Drops onto a dock pane: files from the desktop through Tauri's own drag-drop event (the webview
   * takes those before the page sees them), and rows from the explorer through the event its drag
   * dispatches on the element under the pointer (`cf-explorer-drop`). Only while on screen — a
   * hidden pane is not under any pointer, and a listener per hidden pane would be all cost.
   */
  useEffect(() => {
    const box = containerRef.current?.parentElement;
    if (!visible || !box || !dockRef.current || readOnlyRef.current) return;
    const onExplorerDrop = (event: Event) => typePaths((event as CustomEvent<string[]>).detail ?? []);
    box.addEventListener("cf-explorer-drop", onExplorerDrop);
    let unlisten: (() => void) | null = null;
    let disposed = false;
    const inside = (x: number, y: number) => {
      const el = elementAtDropPoint(x, y);
      return !!el && box.contains(el);
    };
    try {
      void getCurrentWebview()
        .onDragDropEvent((event) => {
          const payload = event.payload;
          if (payload.type === "leave") return setDropOver(false);
          const hit = inside(payload.position.x, payload.position.y);
          if (payload.type === "drop") {
            setDropOver(false);
            if (hit) typePaths(payload.paths);
          } else setDropOver(hit);
        })
        .then((stop) => {
          if (disposed) stop();
          else unlisten = stop;
        })
        .catch(() => {});
    } catch {
      // No webview (tests): nothing to listen to.
    }
    return () => {
      disposed = true;
      unlisten?.();
      box.removeEventListener("cf-explorer-drop", onExplorerDrop);
      setDropOver(false);
    };
  }, [visible, typePaths]);

  /**
   * Repaints every row xterm is already holding.
   *
   * Not a redraw of new output — the buffer is untouched and correct throughout. This is for the
   * case where the *renderer* has nothing on it while the buffer does: one built or torn down
   * while this pane was `display: none`, or a WebGL context the browser took back. `refresh`
   * marks the rows dirty and lets xterm draw them on the next frame, which is the only public way
   * to say "what you are showing is not what you are holding".
   */
  const repaint = () => {
    const term = termRef.current;
    if (term) term.refresh(0, term.rows - 1);
  };

  /**
   * Fits xterm to its box and tells the PTY — but only once the box has one.
   *
   * The guard is the point. `FitAddon` divides the available height by the cell height and floors
   * it, so a container measuring zero yields `rows: 1`; a terminal that reports one row to the
   * shell gets a prompt drawn for one row, and every redraw after that is offset. A dock opening
   * from `height: 0`, a pane behind a `hidden` class and a window being restored all pass through
   * exactly that state, and none of them is a moment worth measuring.
   */
  const fitAndReport = (term: Terminal, fitAddon: FitAddon) => {
    const box = containerRef.current;
    // One cell, not one pixel. `clientHeight` is the padding box, so while the padding sat on this
    // node the guard could never fire — a dock at `height: 0` still measured 16px, `fit()` floored
    // to a single row, and the shell got a SIGWINCH telling it the terminal was one row tall on
    // *every* dock open. The padding has moved to the wrapper, which fixes that by itself; the
    // floor stays because a box shorter than one row cannot be fitted to a meaningful size anyway,
    // and this is exactly the state a dock opening from zero passes through.
    if (!box || box.clientHeight < MIN_FIT_PX || box.clientWidth < MIN_FIT_PX) return;
    fitAddon.fit();
    // Nothing to tell the shell if nothing changed. A resize drag fires this on every animation
    // frame, and each call is an IPC round trip plus a pty reflow — which on Windows is a ConPTY
    // re-render of the whole screen buffer.
    if (term.cols === reportedRef.current.cols && term.rows === reportedRef.current.rows) return;
    reportedRef.current = { cols: term.cols, rows: term.rows };
    // A read-only pane has no pty to tell; xterm has already reflowed itself.
    if (!readOnlyRef.current) void resizeTerminal(sessionId, term.cols, term.rows);
  };

  const refit = () => {
    if (!visible) return;
    // A panel beside the dock opening by its real width resizes this box on every frame for a
    // moment; the shell hears about the width it lands on, once — see `useEdgeSlide`.
    if (edgeMoving()) {
      whenEdgeSettles(refit);
      return;
    }
    const term = termRef.current;
    const fitAddon = fitRef.current;
    if (term && fitAddon) fitAndReport(term, fitAddon);
  };

  /**
   * What a pane needs on the way back from `display: none`, which is more than a refit.
   *
   * **The renderer comes back holding nothing, and only an option change tells it so.**
   *
   * The buffer is intact throughout — it is the renderer that is empty. The WebGL addon is disposed
   * when this pane is hidden and built again when it returns (see the effect below), and a renderer
   * that has just replaced another has drawn no rows yet.
   *
   * Writing `fontSize` to a different value and straight back is the public way to say so. xterm's
   * `RenderService` subscribes the font options to `clear()` + `handleResize()` + `_fullRefresh()`,
   * and `OptionsService`'s setter fires on each write that differs from the current value — so this
   * asks for that sequence twice, the second landing on the value that was already there. Both
   * writes happen inside one synchronous block, so nothing is ever laid out at the intermediate size.
   *
   * It is *not* about a stale cell measurement, which is what this comment used to claim. xterm 6
   * measures through `TextMetricsMeasureStrategy` (an `OffscreenCanvas`, no DOM node), falls back to
   * a span only if that constructor throws, and `_validateAndSet` keeps the previous value when a
   * measurement comes back zero — commented, in xterm's own source, for exactly the `display: none`
   * case. The cell never zeroes. The refresh is the whole of what this buys.
   *
   * Only on the way *back into view*, never from the `ResizeObserver`: a drag never passes through
   * `display: none`, so its measurement is live, and nudging on every frame of a resize would be
   * two full re-measures a frame for nothing.
   */
  const revive = () => {
    const term = termRef.current;
    const fitAddon = fitRef.current;
    const box = containerRef.current;
    if (!term || !fitAddon || !box || box.clientHeight < 1 || box.clientWidth < 1) return;
    // No font-size nudge here any more.
    //
    // It used to set `fontSize` to `n + 1` and straight back to `n` to force a refresh — and by the
    // comment above, a refresh is the whole of what it bought. But assigning `fontSize` is not a
    // refresh: xterm's setter tears the renderer down and rebuilds it, glyph atlas included, so
    // this was two full renderer rebuilds on *every* hide→show — every tab switch, every dock
    // reopen, for every mounted pane. `repaint()` on the next line is the refresh, and it is a
    // `term.refresh(0, rows - 1)` that marks the rows dirty and lets the existing renderer redraw
    // them on the next frame.
    fitAndReport(term, fitAddon);
    repaint();
  };

  /**
   * Panes hidden via CSS report zero size, so xterm needs putting back together right when one
   * reappears — plus a live `ResizeObserver` for dock-height drags and split-ratio changes while
   * it is actually visible.
   *
   * **Declared before the WebGL effect below, and that order is the fix.** Effects in one commit
   * run in declaration order, so this measures and fits *before* the renderer is rebuilt against
   * the result. The other way round — which is how this used to read — builds the new renderer on
   * the zero-cell measurement `revive` describes, and the pane comes back blank.
   */
  useEffect(() => {
    // What the pane held while hidden goes in first, so it comes back showing where the shell is.
    if (visible) flushHiddenRef.current?.();
    if (visible) revive();
    if (!containerRef.current) return;
    const observer = new ResizeObserver(refit);
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [visible, sessionId]);

  /**
   * GPU rendering, with the DOM renderer as the safety net — and only for the pane on screen.
   *
   * xterm's default renderer builds a `<div>` per visible row and a `<span>` per style run and
   * re-lays that text out on every output frame. In a webview that text is not GPU-accelerated,
   * so a chatty command (a build log, `npm install`) turned into a layout storm that stuttered
   * the whole window, not just this pane. WebGL draws the same glyphs off a texture atlas.
   *
   * It is visually identical to the DOM renderer outside a see-through window, where the ground is
   * opaque and `allowTransparency` is off. Inside one the ground is cleared and the option is on —
   * this addon honours both (its glyph atlas is keyed on the option), which is why the renderer is
   * built again when the glass switches: the effect is keyed on `glass` as well.
   *
   * **Keyed on `visible`, not on `sessionId`.** The addon used to be built beside the terminal and
   * disposed with it, which is to say never: no pane is ever unmounted, so every terminal the user
   * had ever opened held a live WebGL context, a 1024×1024-per-page glyph atlas and a canvas
   * backing store of its own — the last of which is the pane's CSS size × devicePixelRatio² × 4
   * bytes, so on a Retina panel a single hidden pane was megabytes of pixels nothing could draw.
   * The dock mounts a pane per tab of *every* project, so those multiply. The terminal itself,
   * its buffer and its scrollback are untouched by this and stay exactly as they were; only the
   * renderer comes and goes, and a pane brought back gets a new one before its first frame.
   *
   * **Every path out of here repaints, and that is the other half of the fix.** A renderer that
   * has just replaced another one has drawn nothing yet — it holds no rows, it was handed a
   * terminal mid-life, and nothing about loading an addon tells it to catch up. The buffer is
   * whole; saying so is this effect's job on the way in, and `onContextLoss`'s on the way out.
   *
   * Declared *after* the refit above (so the renderer is built against a terminal that has already
   * been measured for the box it is reappearing in) and after the construction effect (so
   * `termRef.current` is set).
   */
  useEffect(() => {
    const term = termRef.current;
    if (!term || !visible) return;
    const key = `${sessionId}|${glass}`;
    // Back on screen: a renderer kept from the last time is this pane's again, not the pool's.
    unparkWebgl(webglRef);
    const held = webglRef.current;
    // One built for another session or another glass setting, or one the GPU switch now forbids, is
    // not reusable — disposing it hands the pane back to the DOM renderer.
    if (held && (held.key !== key || noGpu || webglSlow)) {
      webglRef.current = null;
      held.addon.dispose();
    }
    /** Hands the renderer to the pool on the way out instead of disposing it — see `parkWebgl`. */
    const park = () => {
      const kept = webglRef.current;
      if (!kept) return;
      parkWebgl(webglRef, () => {
        if (webglRef.current === kept) webglRef.current = null;
        kept.addon.dispose();
      });
    };
    // Battery saving at Máximo: no GPU context per terminal — the DOM renderer draws instead, and
    // the cleanup of the WebGL one that was running has already handed back to it.
    if (noGpu || webglSlow) {
      setRenderer("dom");
      repaint();
      return;
    }
    // Kept from the last time this pane was on screen: nothing to build, only rows to redraw.
    if (webglRef.current) {
      setRenderer("webgl");
      repaint();
      return park;
    }
    let retry: number | undefined;
    let disposed = false;

    /**
     * Builds the GPU renderer, and says out loud when it could not.
     *
     * The retry is the part that was missing. `onContextLoss` used to dispose the addon and stop
     * there, which strands the pane on the DOM renderer *for the rest of the session* — and a lost
     * context is not a permanent condition: WebView2 hands one back after a GPU process restart, a
     * driver reset or the machine waking up, all of which are ordinary. Losing the fast renderer to
     * a transient event and never asking again is most of what "the terminals are very slow on
     * Windows" feels like from the outside, because nothing about the pane says anything changed.
     *
     * Bounded, so a webview that will never grant a context is asked a handful of times rather than
     * forever: past `WEBGL_RETRIES` this pane stays on the DOM renderer and reports it.
     */
    const attach = (attempt: number) => {
      if (disposed) return;
      try {
        const addon = new WebglAddon();
        addon.onContextLoss(() => {
          addon.dispose();
          if (webglRef.current?.addon === addon) webglRef.current = null;
          // Lost while parked: nothing left for the pool to release.
          if (!webglRef.current) unparkWebgl(webglRef);
          // This build's effect has already ended — the renderer was kept while hidden, and possibly
          // shown again by a later run that only reused it. A pane on screen asks that later run to
          // build afresh (with retries of its own); a hidden one builds when it is next shown.
          if (disposed) {
            repaint();
            if (visibleRef.current) setWebglEpoch((n) => n + 1);
            return;
          }
          // The DOM renderer it just fell back to starts empty; the repaint is part of the
          // handover, not an extra.
          repaint();
          if (attempt < WEBGL_RETRIES) {
            // Backed off, because a context lost during a GPU process restart cannot be reacquired
            // in the same frame — asking immediately just burns the retry budget.
            retry = window.setTimeout(() => attach(attempt + 1), WEBGL_RETRY_MS * (attempt + 1));
          } else {
            setRenderer("dom");
          }
        });
        // Timed synchronously: what freezes the window is the build itself (shaders linked, the first
        // atlas uploaded, each waiting on the GPU process). Frames are not a measure — a window in the
        // background is given them seconds apart.
        const started = performance.now();
        term.loadAddon(addon);
        const took = performance.now() - started;
        if (took >= WEBGL_SLOW_MS) {
          markWebglSlow(took);
          addon.dispose();
          setRenderer("dom");
          repaint();
          return;
        }
        webglRef.current = { addon, key };
        setRenderer("webgl");
        repaint();
        return;
      } catch {
        // No WebGL in this webview, or `loadAddon` refused it. Nothing to dispose: `webglRef` is
        // assigned on the try's *last* line, so anything that throws leaves it null.
        if (attempt < WEBGL_RETRIES) {
          retry = window.setTimeout(() => attach(attempt + 1), WEBGL_RETRY_MS * (attempt + 1));
        } else {
          setRenderer("dom");
        }
        repaint();
      }
    };

    // A pane just opened (the `+`) is shown at once on the renderer `term.open` gave it, and the GPU
    // one — shaders, glyph atlas, a context of its own, the slow part — is built after that frame is
    // painted, so the click is answered first. Once per pane: coming back from hidden there is a
    // frame's worth of rows to draw either way, and building right away saves drawing them twice.
    let firstFrame = 0;
    let firstTimer: ReturnType<typeof setTimeout> | undefined;
    if (webglOnceRef.current) attach(0);
    else {
      webglOnceRef.current = true;
      firstFrame = requestAnimationFrame(() => {
        firstTimer = setTimeout(() => attach(0), 0);
      });
    }
    return () => {
      disposed = true;
      cancelAnimationFrame(firstFrame);
      if (firstTimer !== undefined) clearTimeout(firstTimer);
      if (retry !== undefined) window.clearTimeout(retry);
      park();
    };
  }, [visible, sessionId, glass, noGpu, webglEpoch]);

  // Unmounted: whatever renderer the pool was keeping for this pane goes with it. Declared after the
  // effect above, so it runs after that effect's cleanup has parked it.
  useEffect(
    () => () => {
      unparkWebgl(webglRef);
      webglRef.current?.addon.dispose();
      webglRef.current = null;
    },
    [],
  );

  return (
    // The wrapper is exactly the box the container used to be, so nothing about xterm's geometry
    // changes — it exists to be the badge's positioning parent, and to keep the badge out of the
    // node xterm owns the children of.
    <div
      ref={paneRef}
      data-terminal-session={sessionId}
      className={`relative h-full w-full ${dropOver ? "ring-2 ring-inset ring-[var(--cf-accent)]" : ""}`}
      // Where the explorer's drag looks when it is released over nothing of its own — see `FileTree`.
      data-cf-terminal-drop={dock ? "" : undefined}
      onContextMenu={(event) => {
        // Claims the right-click before `contextMenuGuard`'s document listener sees it, which is
        // what stops the webview's own Reload/Back menu from appearing over a terminal.
        event.preventDefault();
        setMenu({
          x: event.clientX,
          y: event.clientY,
          hasSelection: termRef.current?.hasSelection() ?? false,
          selection: termRef.current?.getSelection() ?? "",
          lastOutput: shellRef.current?.lastOutput() ?? null,
          agent: dockRef.current?.agentHere?.(cwdRef.current ?? dockRef.current.cwd) ?? null,
          lastDone: lastDoneRef.current,
        });
      }}
    >
      {/* The padding is on this wrapper, never on `containerRef`, and that is load-bearing.

          `FitAddon` measures `terminal.element.parentElement` — the node `term.open()` was called
          with — by reading its *computed* height, which under `box-sizing: border-box` is the
          border box and therefore includes its padding. It then subtracts the padding of `.xterm`
          itself, which has none. Padding on that node was thus counted as usable terminal height
          twice over: it fitted ~16px too many rows, laid `.xterm` out 8px down from the top, and
          sent its last row past the bottom of the clip box — where `overflow-hidden` cut it in
          half, at the very bottom edge of the dock, directly above the status bar. Measured at a
          341px dock: FitAddon saw 307px, fitted 20 rows, and `.xterm` overhung by exactly 8px.
          Which heights it bites at depends on `dockHeight mod cellHeight`, and the cell height
          differs per platform and per display scaling — so the same build can look right on one
          machine and clipped on another, which is how this survived so long.

          Moving the padding out here keeps the visual inset identical and leaves `containerRef` a
          pure content box, so what FitAddon measures is what xterm actually gets. */}
      {/* Let the glass show through a tint close to the ground xterm uses for contrast correction. */}
      <div
        className="h-full w-full p-2"
        style={{ background: glass ? `color-mix(in srgb, ${scheme.ui.bg} 70%, transparent)` : scheme.ui.bg }}
      >
        <div ref={containerRef} className="h-full w-full overflow-hidden" />
      </div>

      {findOpen && searchRef.current && (
        <TerminalSearch addon={searchRef.current} dark={dark} focusToken={findFocus} onClose={closeFind} />
      )}

      {/* Only when the GPU renderer could not be had. Top-right rather than bottom-right, which the
          copy badge owns, and it stays put: this is a condition, not an event — except under the
          find box, which takes the same corner while it is open. */}
      {renderer === "dom" && !findOpen && (
        <div
          title={t("terminal.softwareRendererHint")}
          className="pointer-events-none absolute right-3 top-3 z-10 flex items-center gap-1 rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] px-1.5 py-0.5 text-[10.5px] text-[var(--cf-text-muted)] opacity-70"
        >
          <TriangleAlert size={10} className="text-[var(--cf-warning)]" />
          {t("terminal.softwareRenderer")}
        </div>
      )}

      {/* Bottom-right, where terminal output isn't: a shell's cursor sits at the *start* of the
          last line, so the corner opposite it is the one square of the pane a badge can occupy
          without covering what was just copied. Inert to the mouse, so it can never eat a click
          landing on the terminal underneath it. */}
      {copied && (
        <div className="cf-fade-in pointer-events-none absolute bottom-3 right-3 z-10 flex items-center gap-1 rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] px-2 py-1 text-[11px] text-[var(--cf-text-muted)] shadow-[var(--cf-shadow)]">
          <Check size={11} className="text-[var(--cf-success)]" />
          {t("terminal.copied")}
        </div>
      )}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={[
            // Shown greyed rather than hidden when there is nothing selected: the menu keeps the
            // same shape and the same entry in the same place whichever way you opened it.
            //
            // `leading` rather than `icon` because `ContextMenu` spins a disabled item's icon — it
            // reads `disabled` as "in flight", which is what it means where that came from. Here it
            // means "nothing to copy", and a copy glyph turning in circles would say the opposite.
            {
              label: t("terminal.copy"),
              leading: <Copy size={13} className="shrink-0 opacity-70" />,
              disabled: !menu.hasSelection,
              onClick: () => copySelection(),
            },
            ...(readOnly ? [] : [{ label: t("terminal.paste"), icon: ClipboardPaste, onClick: pasteClipboard }]),
            // Only once the shell has marked a finished command — see `shellIntegration`.
            ...(menu.lastOutput !== null
              ? [
                  {
                    label: t("terminal.copyLastOutput"),
                    leading: <TextSelect size={13} className="shrink-0 opacity-70" />,
                    onClick: () => copyText(menu.lastOutput ?? ""),
                  },
                ]
              : []),
            { label: t("terminal.find"), icon: Search, separated: true, onClick: openFind },
            { label: t("terminal.clear"), icon: Eraser, onClick: () => termRef.current?.clear() },
            { label: t("terminal.saveOutput"), icon: FileDown, onClick: () => void saveOutput() },
            ...(dock
              ? [
                  {
                    label: t("terminal.askAi"),
                    leading: <AiSparkles size={13} />,
                    separated: true,
                    // The selection, else the last command's output, else the screen's last lines.
                    onClick: () =>
                      dock.onAskAi(
                        menu.selection || menu.lastOutput || allText().split("\n").slice(-60).join("\n"),
                      ),
                  },
                  ...(dock.onSendToAgent && menu.agent
                    ? [
                        {
                          // Only in an agent's own worktree, and named after the task: this sends a
                          // turn to something that edits files, so it must be obvious *whose* turn
                          // it is before it is clicked.
                          label: t("terminal.sendToAgent", { name: menu.agent.title }),
                          leading: <AiSparkles size={13} />,
                          onClick: () =>
                            dock.onSendToAgent?.(menu.agent?.id ?? "", {
                              command: menu.lastDone?.command ?? null,
                              exit: menu.lastDone?.exit ?? null,
                              // The same ladder «ask the AI» uses: what you selected, else what the
                              // last command printed, else what is on screen.
                              output:
                                menu.selection || menu.lastOutput || allText().split("\n").slice(-60).join("\n"),
                            }),
                        },
                      ]
                    : []),
                  {
                    label: t("terminal.newHere"),
                    icon: FolderPlus,
                    separated: true,
                    onClick: () => dock.onNewHere(cwdRef.current ?? dock.cwd),
                  },
                  ...(cwdRef.current
                    ? [{ label: t("terminal.revealFolder"), icon: SquareArrowOutUpRight, onClick: () => void openPath(cwdRef.current!).catch((e: unknown) => pushErrorToast(String(e))) }]
                    : []),
                  { label: t("terminal.restart"), icon: RotateCcw, onClick: dock.onRestart },
                ]
              : []),
            ...(onClose
              ? [{ label: closeLabel ?? t("terminal.close"), icon: X, danger: true, separated: true, onClick: onClose }]
              : []),
          ]}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}
