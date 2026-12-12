import { ChevronDown, GitBranch, Lock, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { NotificationBell } from "./NotificationBell";
import { RemoteActions } from "../git/RemoteActions";
import { AgentActivity } from "./AgentActivity";
import { ServicesActivity } from "./ServicesActivity";
import { FlowsActivity } from "./FlowsActivity";
import { MeetingActivity } from "./MeetingActivity";
import { SpeechActivity } from "./SpeechActivity";
import { TeamCallActivity } from "./TeamCallActivity";
import { CodiActivity } from "./CodiActivity";
import { CompletionActivity } from "./CompletionActivity";
import { EnginesActivity } from "./EnginesActivity";
import { BatteryMeter } from "./BatteryMeter";
import { SystemMeter } from "./SystemMeter";
import { UsageMeter } from "./UsageMeter";
import { useRepoStore } from "../../state/repoStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { useUiStore } from "../../state/uiStore";
import { useT } from "../../state/languageStore";
import { useShortcutHint } from "../../lib/useShortcutHint";
import { useLayoutStore } from "../../state/layoutStore";
import { iconButtonClass } from "../common/Button";

/**
 * Folds and unfolds the projects panel. First thing on the bar, standing on the axis of the panel's
 * foot — the dock and settings buttons directly above it — so it reads as the last of that column
 * rather than as a bar control, and it never lands on content: the bar runs under both panels.
 *
 * This is the fourth place it has been, and the one the user chose (2026-09-26). On the seam, level
 * with the workspace switcher, it collided with whatever an app drew against the seam — the
 * Editor's activity rail, Settings' nav; in the title row it was "muy aparte del panel" and, with no
 * traffic lights, sat where macOS puts them; beside the switcher it was noise in the panel's first
 * row. The seam is a plain seam again — see `Sidebar`, which also carries the `id` named here.
 *
 * `PanelLeft*` rather than the chevrons the seam disc wore: a bare `«` on a status bar reads as
 * "back", and this pair is what the Changes dock and the GraphQL explorer already flip for theirs.
 * The key cap comes from the binding registry through `hint`, never from a hand-written chord.
 *
 * What did move with it is the panel's way of pointing at it: hover anywhere on the projects panel,
 * folded or not, and the glyph turns the accent colour — the glyph alone, no ring (the user's call
 * when the button moved: the seam disc's breathing ring was "para que el usuario sepa dónde hacer
 * clic", and a coloured icon says the same with less). Since 2026-12-12 the glyph also breathes on
 * the seam disc's rhythm («que parpadee como lo hace el de configuración»). `cf-sidebar-fold` is the hook
 * `index.css` reaches from the panel through the frame; see `.cf-sidebar-zone` there.
 */
/**
 * The bar's row, lifted 3px (user, 2026-12-11: «todos los textos e iconos están muy abajo»). The
 * column above ends in a 6px gap (`pb-1.5` in `App`), so the strip the eye reads as the bar is that
 * gap plus these 28px, and centring in the 28px alone put everything ~3px under its middle.
 */
const BAR_CLASS = "relative -top-[3px] flex h-7 shrink-0 items-center text-[12px] text-[var(--cf-text-muted)]";

/** The fold button: the foot buttons' width (`w-8`) and the bar's whole height (`h-7`). */
const FOLD_BUTTON_SIZE = "!h-7 !w-8 !rounded-lg";
const FOLD_GLYPH = 18;

function SidebarFoldButton() {
  const collapsed = useLayoutStore((s) => s.flags.sidebarCollapsed);
  const toggleFlag = useLayoutStore((s) => s.toggleFlag);
  const t = useT();
  const hint = useShortcutHint();
  const label = collapsed ? t("sidebar.expandProjects") : t("sidebar.collapseProjects");
  return (
    <button
      onClick={() => toggleFlag("sidebarCollapsed")}
      aria-label={label}
      aria-expanded={!collapsed}
      aria-controls="cf-sidebar"
      title={hint("panel.sidebar", label)}
      className={`cf-sidebar-fold ${iconButtonClass({ size: "sm", className: FOLD_BUTTON_SIZE })}`}
    >
      {/* As wide as the foot buttons above it and as tall as the bar, with a glyph a size up from
          theirs (user, 2026-12-09: «agranda y centra»; 2026-12-07 the 22px one was too small). */}
      {collapsed ? <PanelLeftOpen size={FOLD_GLYPH} /> : <PanelLeftClose size={FOLD_GLYPH} />}
    </button>
  );
}

/**
 * The fold button's column, mirroring `BellSlot` on the other end: as wide as the folded projects
 * rail (`SIDEBAR_COLLAPSED`, 56px) and flush with the window's left edge, so the button is centred
 * under the panel's foot icons (axis x=28, folded or not) and whatever follows starts on x=56 — the
 * left edge of the view's sheet above (user, 2026-12-07: «el punto del repo empiece desde el panel
 * de arriba, que sea simétrico»). Fixed in both states: following an expanded panel would leave
 * 200px+ of empty bar.
 */
function FoldSlot() {
  return (
    // No nudge of its own: the whole bar is lifted now (`BAR_CLASS`), and the old 2px here would
    // lift the glyph twice.
    <div className="flex w-14 shrink-0 justify-center">
      <SidebarFoldButton />
    </div>
  );
}

export function StatusBar() {
  const project = useWorkspaceStore((s) => s.activeProject());
  const status = useRepoStore((s) => s.status);
  const branches = useRepoStore((s) => s.branches);
  const toggleBranchSwitcher = useUiStore((s) => s.toggleBranchSwitcher);
  const t = useT();
  const hint = useShortcutHint();

  if (!project) {
    return (
      <footer className={BAR_CLASS}>
        <FoldSlot />
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span>{t("statusbar.openProject")}</span>
          {/* Also here, with no project open: agent runs, generations and API work are scoped to the
              workspace, not to a repository, so they can finish while this bar is in its empty state. */}
          <div className="cf-bar-group ml-auto flex items-center">
            <AgentActivity />
            <ServicesActivity />
            <FlowsActivity />
            <MeetingActivity />
            <CodiActivity />
            <TeamCallActivity />
            <SpeechActivity />
            <CompletionActivity />
            <EnginesActivity />
            <SystemMeter />
            <BatteryMeter />
            <UsageMeter />
            <BellSlot />
          </div>
        </div>
      </footer>
    );
  }

  const current = branches.find((b) => b.is_head);

  return (
    <footer className={BAR_CLASS}>
      {/* The fold button leads the row in its own column (`FoldSlot`), centred on the axis of the
          panel's foot. The rest sits in a wrapper of its own so the row's gap never falls between
          the slot and the repository: the dot starts exactly on the sheet's left edge. */}
      <FoldSlot />
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {/* Never truncated. This is the answer to "which repository am I about to push?", and a name
            cut at 140px turned two repos that share a prefix — `acme-api-gateway` and
            `acme-api-gateway-v2` — into the same label on the one bar that is always on screen.
            `whitespace-nowrap` so a long name stays one line in an 8px-tall bar; what gives instead
            is the branch beside it, which the git actions to the right are pinned against by their
            own `shrink-0`. */}
        <span
          className="flex shrink-0 items-center gap-1 whitespace-nowrap font-medium text-[var(--cf-text)]"
          title={project.local_path}
        >
          <span aria-hidden className="h-[7px] w-[7px] shrink-0 rounded-full" style={{ background: project.color }} />
          {project.name}
        </span>
        <span className="h-3 w-px shrink-0 bg-[var(--cf-border)]" />

        {/* Sized to its name, not to the bar. It is allowed to *use* whatever room is left — nothing
            between here and the bell grows — but it does not claim it: with `flex-1` the button's box
            stretched to the far edge and carried the git actions with it, which put them against the
            right rim of the window instead of beside the branch they act on. `min-w-0` is what still
            lets the name truncate when the bar genuinely runs out of room. */}
        <button
          onClick={toggleBranchSwitcher}
          title={hint("branch.switcher", t("shortcuts.cmdBranchSwitcher"))}
          className="flex min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
        >
          <GitBranch size={12} className="shrink-0" />
          {/* The one thing on this bar that gives when it runs out of room. A branch name is recovered
              from the switcher this button opens, and a truncated one still says which branch it is —
              they differ at the start (`feature/…`, `hotfix/…`), unlike repository names that share a
              prefix and differ at the end. */}
          <span className="min-w-0 truncate text-left">
            {status?.current_branch ?? (status?.is_detached ? t("statusbar.detachedHead") : "—")}
          </span>
          {current?.is_locked && (
            <span
              className="text-[var(--cf-warning)]"
              title={current.locked_by_rule ? t("branch.lockedByRuleBadge") : t("branch.lockedBadge")}
            >
              <Lock size={11} />
            </span>
          )}
          <ChevronDown size={11} className="shrink-0 text-[var(--cf-text-muted)]" />
        </button>

        <RemoteActions />

        {/* The line blame that sat here moved to the Editor's own status line (2026-09-25), with the
            caret, indentation and line endings: it is about the file being read, not the repository —
            see `EditorStatusLine`. */}

        {/* The one thing on the right. It is not a git action — it reports on agent runs, generations
            and API work, which are the workspace's business rather than this repository's — and it is
            the only control here that speaks while you are looking somewhere else. */}
        {/* Beside the bell, and for the same reason it is here rather than in a settings screen:
            both report on work the app did while you were looking somewhere else.

            The order is what each one asks of the reader. The agent pill comes first because it is
            the only one that is ever *about to be clicked* — it is a way back to work in flight, and
            it is only there while there is any. Then the three machine readings, then the battery,
            then the limits, then the bell: from "something of mine is happening" through "this box is
            busy" to "here is what already finished".

            `cf-bar-group` draws the hairline between each of them — and only between the ones that
            are actually on screen, which is why it is a sibling rule and not six separators. */}
        <div className="cf-bar-group ml-auto flex shrink-0 items-center">
          <AgentActivity />
          <ServicesActivity />
          <FlowsActivity />
          <MeetingActivity />
          <CodiActivity />
          <TeamCallActivity />
          <SpeechActivity />
          <CompletionActivity />
          <EnginesActivity />
          <SystemMeter />
          <BatteryMeter />
          <UsageMeter />
          <BellSlot />
        </div>
      </div>
    </footer>
  );
}

/**
 * The bell, in a slot as wide as the app rail above it and flush with the window's edge — so it
 * stands in the rail's column, centred under its icons (user report, 2026-10-08: it sat a few
 * pixels off that axis). That is also why the bar has no right padding of its own. The hairline
 * before it (`.cf-bar-rail` in `index.css`) stands on the column's edge, where the view's sheet
 * ends above.
 */
function BellSlot() {
  return (
    <div className="cf-bar-rail flex w-12 shrink-0 justify-center">
      <NotificationBell />
    </div>
  );
}
