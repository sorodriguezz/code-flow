import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Copy,
  CornerUpLeft,
  Database,
  GitBranch,
  Globe,
  KeyRound,
  Layers,
  Lock,
  MessageSquare,
  MessagesSquare,
  Minus,
  MonitorSmartphone,
  NotebookPen,
  Pin,
  Send,
  Square,
  Waypoints,
  Network,
  PenTool,
  Play,
  Workflow,
  Wrench,
  Container,
  X,
  type LucideIcon,
} from "lucide-react";
import { useShortcutHint } from "../../lib/useShortcutHint";
import { useKeyboardLayoutStore } from "../../lib/keyboardLayout";
import { ShortcutSequenceOverlay } from "./ShortcutSequenceOverlay";
import { isMac as platformIsMac, usePlatform } from "../../lib/platform";
import { getWindowStatus, subscribeWindowStatus, toggleMaximize } from "../../lib/windowControls";
import { returnThisIsland } from "../../lib/islandReturn";
import { WINDOW } from "../../lib/windowIdentity";
import { GLOBAL_APP_REFS } from "../../lib/satelliteGlobalApps";
import { parseFileIslandRef, useFileIslandStore } from "../../lib/editorIslands";
import { parseChatIslandRef } from "../../lib/chatIslandSync";
import { useWindowStore } from "../../state/windowStore";
import { pushErrorToast } from "../../state/toastStore";
import { FileGlyph } from "../common/FileGlyph";
import { useRepoStore } from "../../state/repoStore";
import { useUiStore } from "../../state/uiStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { RemoteActions } from "../git/RemoteActions";
import { useDesignStore } from "../../state/designStore";
import { useT } from "../../state/languageStore";
import { Tooltip } from "../common/Tooltip";
import { StageChip } from "../common/StageChip";
import { iconButtonClass } from "../common/Button";
import { monogram, monogramStyle } from "../../lib/monogram";
import { setChromeSlot } from "./ChromeSlot";
import type { TranslationKey } from "../../lib/i18n/translations";
import type { Workspace } from "../../types/domain";

const win = getCurrentWindow();

/**
 * The branch list, behind a `lazy` boundary.
 *
 * The same component the shell opens from its status bar, and deliberately the same one: switching
 * branch, bringing a remote branch down, fetching and pulling one you are not standing on are four
 * sets of rules about when each is possible, and a second list would be a second place for them to
 * be *nearly* right. It imports only `repoStore`, `languageStore` and lucide — nothing of the shell
 * — so it costs this bundle nothing that a satellite does not already carry.
 *
 * `lazy` because most windows never open it: the whole point of `window.html` is that a satellite
 * starts small, and a dialog nobody has asked for should not be in the first paint.
 */
const BranchSwitcherModal = lazy(() =>
  import("./BranchSwitcherModal").then((m) => ({ default: m.BranchSwitcherModal })),
);

/**
 * A satellite's title bar: what this window holds, which workspace that is, and the way back.
 *
 * # Why it is not `TitleBar`
 *
 * The main bar carries the workspace switcher, the search box, back/forward
 * and the chat toggle — every one of which is a way to make the window show something else, which
 * is the one thing a satellite must not offer. Sharing the component and hiding two-thirds of it
 * would leave the shell's imports in this window's bundle, which is the cost `window.html` exists
 * to avoid.
 *
 * # The workspace chip is a control, for an app window
 *
 * This window holds its own workspace and does not follow the main one — see `SatelliteApp` — so
 * the chip that says which workspace it is on is also how you change it. That is the whole point of
 * a second window: keep Notes on one workspace while the shell goes somewhere else.
 *
 * A **repository** window gets the readout instead. Its workspace is a fact about the repository it
 * holds rather than a choice, so a picker there would be offering to put the window somewhere its
 * own contents are not.
 *
 * # Why a repository window carries fetch, pull and push
 *
 * Because the window is otherwise a dead end for them. Those three live in the main window's status
 * bar, which a satellite does not have, so a detached repository had four working tabs — graph,
 * changes, editor, pipelines — and no way to reach its remote: you went back to the main window,
 * selected that repository *there*, pressed fetch, and came back. That is precisely the round trip
 * detaching the window was meant to remove.
 *
 * They are not a shell affordance in the way the switcher is. Every one of them acts on the
 * repository this window already holds, through this window's own `repoStore` — nothing here can
 * make the window show something else, which is the line the rest of this bar is drawn along. See
 * `RemoteActions`, which is the same control the status bar renders.
 *
 * The branch comes with them, and it is a **control**, not the readout it started as. It began as a
 * readout because push and pull are about the current branch and three buttons with no subject
 * named anywhere on the window are three buttons you have to guess at — that reasoning still holds
 * and is why the branch is here at all. What it got wrong was the next step: having been told which
 * branch this window is on, the only way to be on another one was to go back to the main window,
 * select this repository *there*, switch, and come back. That is the same round trip the three
 * buttons beside it exist to remove, and the graph tab below does not close it either — it can
 * check a branch out, but it cannot bring a remote one down as a local one, and it cannot fetch or
 * pull a branch you are not standing on.
 *
 * So it opens `BranchSwitcherModal`, the shell's own list, which does all four. That does not make
 * it a shell affordance: like fetch, pull and push, everything in it acts on the repository this
 * window already holds, through this window's own `repoStore`. Nothing in it can make the window
 * show a *different* repository, which is the line the rest of this bar is drawn along.
 */

export function WindowsControls() {
  const maximized = useSyncExternalStore(subscribeWindowStatus, () => getWindowStatus().maximized);
  const t = useT();
  return (
    // `data-window-control` for the same reason the main bar's carry it: these belong to the window
    // rather than the app, and an overlay laid across them must hand their presses back.
    // Full height and flush with the corner, like the main window's — see `TitleBar`.
    <div className="flex self-stretch">
      <button
        aria-label={t("windows.minimize")}
        data-window-control="minimize"
        onClick={() => win.minimize()}
        className="flex h-full w-[46px] items-center justify-center text-[var(--cf-text)]/70 hover:bg-[var(--cf-press)]"
      >
        <Minus size={14} />
      </button>
      <button
        aria-label={maximized ? t("windows.restore") : t("windows.maximize")}
        data-window-control="maximize"
        onClick={() => void toggleMaximize().catch((e) => console.error("toggleMaximize", e))}
        className="flex h-full w-[46px] items-center justify-center text-[var(--cf-text)]/70 hover:bg-[var(--cf-press)]"
      >
        {maximized ? <Copy size={11} className="-scale-x-100" /> : <Square size={12} />}
      </button>
      <button
        aria-label={t("common.close")}
        data-window-control="close"
        onClick={() => win.close()}
        className="flex h-full w-[46px] items-center justify-center text-[var(--cf-text)]/70 hover:bg-red-500 hover:text-white"
      >
        <X size={14} />
      </button>
    </div>
  );
}

/** The same «Global» crumb as the main window's `ChromeScope`: no picker, because the app does not follow a workspace. */
function GlobalCrumb() {
  const t = useT();
  return (
    <Tooltip side="bottom" label={t("tabbar.scopeGlobalHint")}>
      <span
        aria-label={t("tabbar.scopeGlobal")}
        className="flex h-7 min-w-0 shrink-0 cursor-default select-none items-center gap-2 pl-1 pr-1.5 text-[13px] font-semibold text-[var(--cf-text)]"
      >
        <span
          aria-hidden
          className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[6px]"
          style={monogramStyle("var(--cf-text-muted)")}
        >
          <Globe size={12} />
        </span>
        <span className="max-w-[200px] truncate">{t("tabbar.scopeGlobal")}</span>
      </span>
    </Tooltip>
  );
}

export function SatelliteTitleBar() {
  // Through the hook so the component re-renders if the answer ever arrives late, and compared
  // here rather than calling `isMac()` directly — same value, one source.
  const isMac = usePlatform() === "macos";
  const fullscreen = useSyncExternalStore(
    subscribeWindowStatus,
    () => platformIsMac() && getWindowStatus().fullscreen,
  );
  const workspace = useWorkspaceStore((s) => s.workspaces.find((w) => w.id === s.activeWorkspaceId) ?? null);
  const projects = useWorkspaceStore((s) =>
    s.activeWorkspaceId ? s.projectsByWorkspace[s.activeWorkspaceId] : undefined,
  );
  const t = useT();
  // Key caps drawn for the user's keyboard here too — see `lib/keyboardLayout`.
  useEffect(() => {
    void useKeyboardLayoutStore.getState().init();
  }, []);

  const spec = WINDOW.satellite;
  const project = spec?.kind === "repo" ? (projects?.find((p) => p.id === spec.refId) ?? null) : null;
  const app = appMeta(spec?.refId ?? "");
  /** A design's prototype in its own window: it shows one design, so it has no workspace to pick
   *  and nothing to send back to the main window — closing it is the way back. */
  const prototype = spec?.kind === "app" && spec.refId.startsWith("design-prototype:");
  const designName = useDesignStore((s) => (prototype ? (s.current?.name ?? null) : null));
  /** What the bar says this window is. A repository's name is user data and is shown as-is; an
   *  app's is a translated label, looked up from the same key the rail uses. */
  const name =
    spec?.kind === "repo" ? (project?.name ?? t("windows.repoElsewhereShort")) : t(app.labelKey);
  // A chat island is a reference window too: it can be kept on top.
  const floating = spec?.kind === "file" || spec?.kind === "chat";
  const returnLabel =
    spec?.kind === "chat" ? t("windows.returnChat") : floating ? t("windows.returnFile") : t("windows.reattach");

  /** Sends this window's contents back to the main window — see `returnThisIsland`, which «Codi»'s
   *  `island.return` runs too, so both ways back hand a floating editor's buffer over first. */
  const reattach = () => returnThisIsland();

  return (
    <div
      data-tauri-drag-region
      // Part of the frame, like the main window's title row: no fill of its own (it used to name
      // `--cf-bg-elevated`, a token nothing defines, so it was transparent anyway) and no rule under
      // it — the sheet below starts where the frame ends.
      className={`flex h-11 shrink-0 select-none items-center gap-2 pl-3 text-[13px] ${isMac ? "pr-2" : ""}`}
    >
      {/* The main window's left edge, exactly — the same `pl-3`, the same 62px of room and the same
          gap after it. AppKit draws the traffic lights at the same spot in both windows too
          (`windows.rs` copies the main window's `trafficLightPosition`), so the title sits on the
          lights' line and a step away from the last of them. At AppKit's default spot, with no
          `pl-3`, it sat under their middle and hard against the green one.

          Where there are no lights — Windows, Linux, fullscreen — there is no spacer either, not
          even a small one: the crumb's tile then lands at 12 + 4 = 16, on the same line as the
          first repository tab's label below it (`px-1.5` + `px-2.5`) and the sheet's own content.
          A 4px spacer plus the gap put it 12px further in, which read as a title that did not
          belong to the window under it (user report, on Windows). */}
      {isMac && !fullscreen && (
        <div className="flex shrink-0 items-center">
          <div aria-hidden className="w-[62px]" />
        </div>
      )}

      {spec?.kind === "file" ? (
        <FileCrumb refId={spec.refId} />
      ) : spec?.kind === "chat" ? (
        <ChatCrumb refId={spec.refId} />
      ) : spec?.kind === "repo" ? (
        // The repository crumb the main window's title row draws: its monogram and its name.
        // `min-w-0` so it gives when the bar runs out of room — a repository window also carries
        // the workspace, a branch and three buttons.
        <span className="flex h-7 min-w-0 items-center gap-2 pl-1 pr-1 font-semibold text-[var(--cf-text)]">
          {project && (
            <span
              aria-hidden
              className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[6px] text-[10.5px] font-bold tracking-[0.02em]"
              style={monogramStyle(project.color)}
            >
              {monogram(project.name)}
            </span>
          )}
          <span className="min-w-0 truncate">{name}</span>
        </span>
      ) : (
        // "Workspace › App", as the main window says it — the workspace crumb being this window's
        // picker, since an app window holds its own workspace. Then the slot an app puts its own
        // mode controls in (Especificación's three modes), exactly as in the main window.
        <>
          {prototype ? null : spec && GLOBAL_APP_REFS.includes(spec.refId) ? (
            <>
              <GlobalCrumb />
              <ChevronRight size={14} className="shrink-0 text-[var(--cf-text-faint)]" />
            </>
          ) : (
            workspace && (
              <>
                <WorkspacePicker current={workspace} />
                <ChevronRight size={14} className="shrink-0 text-[var(--cf-text-faint)]" />
              </>
            )
          )}
          <span className="flex h-7 min-w-0 items-center gap-2 px-1 font-semibold text-[var(--cf-text)]">
            <app.icon size={15} className="shrink-0 text-[var(--cf-accent)]" />
            <span className="min-w-0 truncate">{name}</span>
            {designName && <span className="min-w-0 truncate font-normal text-[var(--cf-text-muted)]">{designName}</span>}
            {app.stage && (
              <StageChip stage={app.stage} title={app.stageHintKey ? t(app.stageHintKey) : undefined} />
            )}
          </span>
          <span ref={setChromeSlot} className="ml-2 flex min-w-0 items-center gap-2" />
        </>
      )}

      {workspace && spec?.kind === "repo" && (
        <span
          className="flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-[12px] text-[var(--cf-text-muted)] shadow-[inset_0_0_0_1px_var(--cf-border)]"
          title={t("windows.workspaceOfRepo")}
        >
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: workspace.color }} />
          {workspace.name}
        </span>
      )}

      {spec?.kind === "repo" && <RepoRemote />}

      <div className="flex-1" data-tauri-drag-region />

      {/* Every island, not only a file's or a chat's: an app kept in sight — the API client beside
          the editor, the database beside the code — is the same reason to tear one off (user
          request, 2026-11-18). */}
      <KeepOnTop />

      {!prototype && (
      <Tooltip
        side="bottom"
        label={returnLabel}
        description={spec?.kind === "chat" ? t("windows.returnChatHint") : floating ? t("windows.returnFileHint") : t("windows.reattachHint")}
      >
        <button
          onClick={reattach}
          aria-label={returnLabel}
          className={iconButtonClass({ size: "sm" })}
        >
          <CornerUpLeft size={15} />
        </button>
      </Tooltip>
      )}

      {!isMac && <WindowsControls />}
      {/* What a sequence can do next (⌃⇧G then P pulls): this window's dispatcher starts them too —
          the repository window's git keys, a floating editor's. Fixed, so where it sits here is moot. */}
      <ShortcutSequenceOverlay />
    </div>
  );
}

/**
 * The current branch and the three remote actions, for a repository window.
 *
 * Left of the drag region and right after the workspace chip, so the bar reads the way the main
 * window's status bar does: repository, then branch, then what you can do to its remote.
 *
 * Nothing at all until the branches have loaded — `setRepoPath` refreshes them on mount, and a
 * skeleton for a row of icons in a 44px bar would be more movement than the thing it stands in for.
 */
function RepoRemote() {
  const branch = useRepoStore((s) => s.branches.find((entry) => entry.is_head) ?? null);
  const detached = useRepoStore((s) => s.status?.is_detached ?? false);
  const name = useRepoStore((s) => s.status?.current_branch ?? null);
  /**
   * From `uiStore`, not local state, and the reason is the keyboard.
   *
   * `uiStore` is per webview, so this window's flag is its own — the shell's ⌘⇧B does not reach it
   * and cannot open this. What sharing the *field* buys is that `branch.switcher`'s existing `run`
   * works here untouched (see `useRemoteActionShortcuts`), so the chord this button's tooltip
   * promises is the chord that opens it, in both windows, with one binding to rebind.
   */
  const switcherOpen = useUiStore((s) => s.branchSwitcherOpen);
  const toggleSwitcher = useUiStore((s) => s.toggleBranchSwitcher);
  const closeSwitcher = useUiStore((s) => s.closeBranchSwitcher);
  const t = useT();
  const hint = useShortcutHint();

  if (!name && !detached) return null;

  return (
    <>
      <button
        type="button"
        onClick={toggleSwitcher}
        // The chord works in this window too — `useRemoteActionShortcuts` does not bind it, but the
        // hint is what tells the user the switcher is the same one they know from the shell.
        title={hint("branch.switcher", t("shortcuts.cmdBranchSwitcher"))}
        aria-haspopup="dialog"
        className="flex h-6 min-w-0 shrink items-center gap-1.5 rounded-md px-1.5 text-[12px] text-[var(--cf-text-muted)] transition-colors hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
      >
        <GitBranch size={13} className="shrink-0" />
        <span className="min-w-0 truncate">{name ?? t("statusbar.detachedHead")}</span>
        {/* The explanation for a greyed-out push, in the same glyph the status bar uses. Without it
            the button is disabled with its reason only in a tooltip. */}
        {branch?.is_locked && (
          <span
            className="shrink-0 text-[var(--cf-warning)]"
            title={branch.locked_by_rule ? t("branch.lockedByRuleBadge") : t("branch.lockedBadge")}
          >
            <Lock size={11} />
          </span>
        )}
        <ChevronDown size={12} className="shrink-0 opacity-70" />
      </button>
      <RemoteActions />
      {/* No fallback: the dialog is the whole of what this renders, and a skeleton of it flashing
          over the window for the length of one chunk fetch is more movement than the wait. */}
      {switcherOpen && (
        <Suspense fallback={null}>
          <BranchSwitcherModal onClose={closeSwitcher} />
        </Suspense>
      )}
    </>
  );
}

/**
 * What a floating editor holds: the file — its glyph, its name, the unsaved dot its tab wears — and,
 * dimmed after it, the repository and folder it lives in, which a bare name cannot say (two
 * `index.ts` windows side by side are otherwise the same window). The editor inside keeps the name
 * current (`useFileIslandStore`); until it is up, the window's own id says it.
 */
function FileCrumb({ refId }: { refId: string }) {
  const target = parseFileIslandRef(refId);
  const shown = useFileIslandStore((s) => s.path);
  const dirty = useFileIslandStore((s) => s.dirty);
  const projectName = useWorkspaceStore((s) => {
    if (!target) return null;
    for (const list of Object.values(s.projectsByWorkspace)) {
      const found = list.find((p) => p.id === target.projectId);
      if (found) return found.name;
    }
    return null;
  });
  const path = shown ?? target?.path ?? "";
  const cut = path.lastIndexOf("/");
  const name = cut >= 0 ? path.slice(cut + 1) : path;
  const folder = cut > 0 ? path.slice(0, cut) : "";
  const where = [projectName, folder].filter(Boolean).join(" · ");
  return (
    // `deep`: the whole crumb is a handle. A floating window is moved about far more than a screen of
    // the app is, and its name is where the hand goes to pick it up.
    <span data-tauri-drag-region="deep" className="flex h-7 min-w-0 items-center gap-2 pl-1 pr-1" title={path}>
      <span className="flex shrink-0 items-center">
        <FileGlyph path={path} size={15} />
      </span>
      <span className="min-w-0 shrink-0 truncate font-semibold text-[var(--cf-text)]">{name}</span>
      {dirty && <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--cf-accent-fill)]" />}
      {where && <span className="min-w-0 truncate text-[12px] text-[var(--cf-text-faint)]">{where}</span>}
    </span>
  );
}

/**
 * A chat island's name: the conversation's title as it was when the window opened (what the OS
 * calls the window too), and whether it is a repository's or the workspace's.
 */
function ChatCrumb({ refId }: { refId: string }) {
  const t = useT();
  const ref = parseChatIslandRef(refId);
  const title = useWindowStore((s) => s.satellites.find((w) => w.label === WINDOW.label)?.title ?? "");
  const where = useWorkspaceStore((s) => {
    if (!ref) return null;
    if (ref.surface === "ws") return s.workspaces.find((w) => w.id === ref.workspaceId)?.name ?? null;
    for (const list of Object.values(s.projectsByWorkspace)) {
      const found = list.find((p) => p.id === ref.projectId);
      if (found) return found.name;
    }
    return null;
  });
  const Icon = ref?.surface === "ws" ? Layers : MessageSquare;
  return (
    <span data-tauri-drag-region="deep" className="flex h-7 min-w-0 items-center gap-2 pl-1 pr-1" title={title}>
      <Icon size={15} className="shrink-0 text-[var(--cf-accent)]" />
      <span className="min-w-0 shrink-0 truncate font-semibold text-[var(--cf-text)]">{title || t("assistant.newChat")}</span>
      {where && <span className="min-w-0 truncate text-[12px] text-[var(--cf-text-faint)]">{where}</span>}
    </span>
  );
}

/**
 * The pin: keeps this window above every other one — the rest of the app's and other applications'
 * alike — until it is pressed again. VS Code's "always on top" for its floating editors, and the
 * reason to tear a file off at all as often as not: a reference kept in sight while you work
 * somewhere else.
 *
 * Starts off: a window that opened above everything would be one you could not get behind.
 */
export function KeepOnTop({ native = false }: { native?: boolean } = {}) {
  const [onTop, setOnTop] = useState(false);
  const t = useT();
  // What the window really is, read once: a reload of the page must not show an unpinned pin on a
  // window that is still above everything.
  useEffect(() => {
    let live = true;
    void win
      .isAlwaysOnTop()
      .then((value) => live && setOnTop(value))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const label = onTop ? t("windows.unpinOnTop") : t("windows.pinOnTop");
  const toggle = () => {
    const next = !onTop;
    void win
      .setAlwaysOnTop(next)
      .then(() => setOnTop(next))
      .catch((e: unknown) => pushErrorToast(String(e)));
  };
  const button = (
    <button
      onClick={toggle}
      aria-pressed={onTop}
      aria-label={label}
      // `native`: the platform's own tooltip, for a bar with a native webview under it that the
      // app's tooltip would be drawn behind («Navegador», `BrowserWindow`).
      title={native ? `${label} — ${t("windows.pinOnTopHint")}` : undefined}
      className={iconButtonClass({ size: "sm", active: onTop })}
    >
      <Pin size={15} className={onTop ? "fill-current" : ""} />
    </button>
  );
  if (native) return button;
  return (
    <Tooltip side="bottom" label={label} description={t("windows.pinOnTopHint")}>
      {button}
    </Tooltip>
  );
}

/**
 * This window's workspace, and the way to change it.
 *
 * Built here rather than reusing the shell's switcher for the reason in the module note: the shell
 * must not be reachable from this bundle. It is a plain popover over `workspaces` — a satellite has
 * no drag-to-reorder, no rename, no colour picker, none of which belong in a window holding one
 * thing.
 *
 * `setActiveWorkspace` and not `followWorkspace`: this *is* a choice, so it is recorded under this
 * window's own key and the window opens here next time.
 */
function WorkspacePicker({ current }: { current: Workspace }) {
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const setActiveWorkspace = useWorkspaceStore((s) => s.setActiveWorkspace);
  const [open, setOpen] = useState(false);
  const t = useT();

  // Close on anything that is not this control. `pointerdown` rather than `click` so a press that
  // starts on the window's drag region does not leave the menu hanging while the window moves.
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (!menuRef.current?.contains(event.target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const menuRef = useRef<HTMLDivElement>(null);

  return (
    <div ref={menuRef} className="relative shrink-0">
      <button
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t("windows.switchWorkspace")}
        // Drawn as the main window's workspace crumb — the tile in the workspace's colour, the name —
        // plus the caret that says this one opens a list.
        className={`flex h-7 min-w-0 items-center gap-2 rounded-md pl-1 pr-1.5 text-[13px] font-semibold text-[var(--cf-text)] transition-colors ${
          open ? "bg-[var(--cf-hover)]" : "hover:bg-[var(--cf-hover)]"
        }`}
      >
        <span
          aria-hidden
          className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[6px]"
          style={monogramStyle(current.color)}
        >
          <Layers size={12} />
        </span>
        <span className="max-w-[200px] truncate">{current.name}</span>
        <ChevronDown size={13} className="shrink-0 text-[var(--cf-text-faint)]" />
      </button>

      {open && (
        <div
          role="menu"
          className="cf-fade-in absolute left-0 top-[calc(100%+4px)] z-50 max-h-[320px] min-w-[200px] overflow-auto rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-[5px] shadow-[var(--cf-shadow)]"
        >
          {workspaces.map((entry) => (
            <button
              key={entry.id}
              role="menuitemradio"
              aria-checked={entry.id === current.id}
              onClick={() => {
                setOpen(false);
                if (entry.id !== current.id) setActiveWorkspace(entry.id);
              }}
              className={`flex h-[30px] w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] transition-colors ${
                entry.id === current.id
                  ? "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]"
                  : "text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
              }`}
            >
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: entry.color }} />
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
              {entry.id === current.id && <Check size={14} className="shrink-0" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The rail's own label key and glyph for an app id — the same pair the main window's title row
 *  shows. Kept beside the bar rather than imported from `AppRail`, which is shell and must not be
 *  reachable from a satellite's bundle; keep the glyphs in step with the rail's by hand. */
// One more list of the rail's apps, and the twelfth place a new one has to be registered. It is the
// easiest to miss because forgetting it breaks nothing visible *inside* the window: the view renders
// from `SatelliteApp`'s own map, so a detached chat drew the whole chat correctly under a title bar
// announcing that this version did not know what the window held. If you are adding an app, the
// symptom to look for is exactly that mismatch.
function appMeta(refId: string): {
  labelKey: TranslationKey;
  icon: LucideIcon;
  stage?: "alpha" | "beta";
  stageHintKey?: TranslationKey;
} {
  switch (refId) {
    case "api:requests":
      return { labelKey: "tabbar.api", icon: Send };
    case "api:database":
      return { labelKey: "tabbar.databases", icon: Database };
    case "agents":
      return { labelKey: "tabbar.agents", icon: Bot };
    case "stories":
      return { labelKey: "tabbar.stories", icon: ClipboardList };
    case "remote":
      return { labelKey: "tabbar.remote", icon: MonitorSmartphone };
    case "notes":
      return { labelKey: "tabbar.notes", icon: NotebookPen };
    case "diagrams":
      return { labelKey: "tabbar.diagrams", icon: Workflow };
    case "vault":
      return { labelKey: "tabbar.vault", icon: KeyRound };
    case "chat":
      return { labelKey: "tabbar.chat", icon: MessagesSquare };
    case "flows":
      return { labelKey: "tabbar.flows", icon: Waypoints };
    case "architecture":
      return { labelKey: "tabbar.architecture", icon: Network };
    case "design":
      return { labelKey: "tabbar.design", icon: PenTool };
    case "toolbox":
      return { labelKey: "tabbar.toolbox", icon: Wrench };
    case "containers":
      return { labelKey: "tabbar.containers", icon: Container };
    default:
      // A design's prototype in its own window (`components/design/PrototypeWindow`).
      if (refId.startsWith("design-prototype:")) return { labelKey: "design.prototypeWindow", icon: Play };
      return { labelKey: "windows.unknownApp", icon: Layers };
  }
}
