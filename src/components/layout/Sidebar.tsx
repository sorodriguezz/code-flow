import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import { ActiveMarker, ActivePill, useSlide } from "../common/ActivePill";
import { EASE_OUT } from "../../lib/motion";
import {
  Archive,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDot,
  CirclePlay,
  Cloud,
  Code2,
  Eye,
  FolderGit2,
  FolderInput,
  FolderX,
  GitBranch,
  GitBranchPlus,
  GitFork,
  GitMerge,
  GitPullRequest,
  Globe,
  Loader2,
  Link2,
  Lock,
  LockOpen,
  Pencil,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  Settings,
  TerminalSquare,
  Trash2,
  Undo2,
  Unlink,
} from "lucide-react";
import {
  HoldProgress,
  slotShift,
  useHoldReorder,
  type HoldReorder,
} from "../../lib/holdReorder";
import { useVcsConnectionsStore } from "../../state/vcsConnectionsStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { useDetachedLabel, useWindowStore } from "../../state/windowStore";
import {
  useMissingProjectsStore,
  useProjectMissing,
  useProjectNotARepo,
} from "../../state/missingProjectsStore";
import { useRepoStore } from "../../state/repoStore";
import { useUiStore } from "../../state/uiStore";
import { useTerminalStore } from "../../state/terminalStore";
import { deriveRunning, ensureServicesSync, useServicesStore } from "../../state/servicesStore";
import { useLayoutStore } from "../../state/layoutStore";
import { projectsFolded, toggleProjects, useProjectsFolded, useShellFitStore } from "../../state/shellFitStore";
import { usePrStore } from "../../state/prStore";
import { useAiPanelStore, useVisiblePrId } from "../../state/aiPanelStore";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  scanFolder,
  findDuplicateProjects,
  type DuplicateProject,
  type FoundRepo,
  revealInFileManager,
  autoLinkProject,
  openRepoInBrowser,
  openExternalUrl,
} from "../../lib/tauri/commands";
import { useExternalEditorStore } from "../../state/externalEditorStore";
import { loadGithubConnections } from "../../lib/githubConnections";
import { loadGitlabConnections } from "../../lib/gitlabConnections";
import { loadBitbucketConnections } from "../../lib/bitbucketConnections";
import { loadAdoConnections } from "../../lib/adoConnections";
import type {
  BitbucketConnection,
  BranchInfo,
  GithubConnection,
  GitlabConnection,
  Project,
  PullRequestSummary,
  StashInfo,
  VcsProvider,
} from "../../types/domain";
import { ResizeHandle } from "../common/ResizeHandle";
import { CollapsibleSection } from "../common/CollapsibleSection";
import { Skeleton, SkeletonRows } from "../common/Skeleton";
import { Tooltip } from "../common/Tooltip";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";
import { monogram, monogramActiveStyle, monogramMarkColor, monogramStyle } from "../../lib/monogram";
import { CloneRepoModal } from "./CloneRepoModal";
import { ImportReposModal } from "./ImportReposModal";
import { CreateBranchModal } from "./CreateBranchModal";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import { ensureFlowContextEntries, flowMenuItems } from "../../state/flowContextStore";
import { SubmodulesSection, TagsSection, WorktreesSection } from "../git/RepoSections";
import { useGitToolsStore } from "../../state/gitToolsStore";
import { projectMenuItems } from "./projectMenu";
import { MoveProjectModal } from "./MoveProjectModal";
import {
  GroupHeader,
  MoveDropStrip,
  PinnedHeader,
  ProjectBadges,
  moveProjectByDrop,
  useProjectArrangement,
} from "./sidebarExtras";
import { useRepoSummaryPolling, useRepoSummaryStore } from "../../state/repoSummaryStore";
import {
  groupTint,
  sectionsOf,
  useSidebarLayout,
  useSidebarLayoutStore,
  type SidebarGroup,
  type SidebarSection,
} from "../../state/sidebarLayoutStore";
import { ConnectAdoModal } from "./ConnectAdoModal";
import { ConnectGithubModal } from "./ConnectGithubModal";
import { ConnectGitlabModal } from "./ConnectGitlabModal";
import { ConnectBitbucketModal } from "./ConnectBitbucketModal";
import { CreatePrModal } from "./CreatePrModal";
import { TicketChip } from "../agents/tickets/TicketChip";
import { StashDiffModal } from "./StashDiffModal";
import { pushErrorToast, pushSuccessToast } from "../../state/toastStore";
import { confirmAction } from "../../state/confirmStore";
import { useT } from "../../state/languageStore";
import { VIEW_ON_KEYS } from "../../lib/providerLabels";
import { useShortcutHint } from "../../lib/useShortcutHint";
import { riseDelay } from "../../lib/rise";
import { PAGE, pageDelay, useIncremental } from "../../lib/useIncremental";
import type { TranslationKey } from "../../lib/i18n/translations";
import { DEFAULT_WORKSPACE_COLOR } from "../../lib/workspaceColors";
import { buttonClass } from "../common/Button";
import { fieldClass } from "../common/recipes";
import { isValidRemoteName, looksLikeGitUrl } from "../../lib/gitErrors";
import { ReturnBurst, useWindowReturn } from "./ReturnBurst";
import { beginEdgeResize, slideTiming, useEdgeSlide, type EdgeSlide } from "../../lib/useEdgeSlide";
import { useSectionFold } from "../../state/sidebarFoldStore";

// The hover-revealed actions on a project row: the same square chip the "clone"/"add repository"
// buttons above the list wear, so every icon-only control in the sidebar answers the pointer the
// same way. Reveal stays tied to the row's own `group` hover.
//
// `hidden` until then, not `opacity-0`: invisible at full width, these three squares were sixty-odd
// pixels of permanently reserved strip, and the name — the one thing a project row is for — was
// truncated to make room for buttons nobody was looking at. Out of the layout, the name has the
// whole row until the pointer arrives, which is the moment there is something to make room for.
// `group-focus-within` keeps them reachable from the keyboard: `display: none` cannot be focused,
// so tabbing to the row's own name button is what brings them out (opacity-0 left them tabbable
// while invisible, which is worse than either).
//
// `relative` so the action sits above the selected row's sliding fill, which is absolutely
// positioned over the whole row — see `ActivePill`.
const ROW_ACTION_CLASS =
  "relative hidden h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] group-hover:flex group-focus-within:flex";

/**
 * The last row of a capped list: reveals the next page, and says how much list is left behind it.
 *
 * No chevron, deliberately — this column spends its chevrons on folds (`CollapsibleSection`, and the
 * pull-request status groups), and a third chevron shape inside it would read as a fold that isn't one.
 * Centred accent text against left-aligned uppercase muted headers is already unambiguous.
 *
 * The label counts the rows this click will actually add, so the last click says "show 3 more" rather
 * than promising ten that do not exist. The remainder rides along muted, because the total in the
 * header stops answering "how deep is this" the moment the list is truncated.
 *
 * Returning `null` at zero is what lets the five call sites be unconditional one-liners.
 */
function ShowMoreRow({ hidden, onClick }: { hidden: number; onClick: () => void }) {
  const t = useT();
  if (hidden <= 0) return null;
  const next = Math.min(hidden, PAGE);
  return (
    <button
      onClick={onClick}
      className="w-full rounded-md px-2 py-1 text-center text-[11px] font-medium text-[var(--cf-accent)] hover:bg-[var(--cf-hover)]"
    >
      {t("sidebar.showMore", { n: next })}
      {hidden > next && (
        <span className="ml-1 text-[var(--cf-text-muted)]">
          · {t("sidebar.showMoreLeft", { n: hidden })}
        </span>
      )}
    </button>
  );
}

/** The repository tree uncovered and covered from its top edge, on the selection pill's spring
 *  (`SLIDE`) — see `ProjectRow`. */
const TREE_SHOWN = "inset(0% 0% 0% 0%)";
const TREE_HIDDEN = "inset(0% 0% 100% 0%)";

/** Narrowest the panel may be dragged: below it repository names and branches were cut to a few
 *  letters (was 200 until 2026-11-23). Past it, the drag folds the panel to its chips. */
const SIDEBAR_MIN = 232;
const SIDEBAR_MAX = 440;
/** Folded, the panel is exactly wide enough for a centred project chip inside its own padding.
 *
 * The settings nav folds to the same 50px and no longer makes quite the same trade: it drops its
 * scroll gutter entirely (`cf-no-scrollbar`), because it holds a fixed set of sections in a
 * fixed-height dialog and cannot realistically overflow. This panel keeps its bar and budgets for
 * it — a project list has no bound — which is what `px-0.5` below is paying for. */
const SIDEBAR_COLLAPSED = 56;

/**
 * The fold's slide (see `useEdgeSlide`): the full panel comes out from behind the rail of chips while
 * the work column beside it moves over by the same distance, so the panel's edge and the view's
 * travel together and nothing is laid out until the panel lands. The column clips what it carries
 * past its far side for that long. On the way open the panel's contents fade up early, on the way
 * shut they go late, so the chips are never swapped for a half-faded copy of themselves.
 */
/**
 * The fold, by the panel's real width: the view beside it is laid out on every frame and moves with
 * the edge — what it centres or pins to its far side included — instead of being carried over and
 * settling once the fold has landed (user report, 2026-10-10). The contents keep the unfolded width
 * and are uncovered by the edge, never reflowed; a terminal in the dock waits for the width it lands
 * on (`edgeMoving`). See `useEdgeSlide`.
 */
function slideSidebar(aside: HTMLElement | null, width: number, opening: boolean): EdgeSlide | null {
  if (!aside || width <= SIDEBAR_COLLAPSED) return null;
  const [from, to] = opening ? [SIDEBAR_COLLAPSED, width] : [width, SIDEBAR_COLLAPSED];
  const landed = beginEdgeResize();
  const timing = slideTiming();
  const animations = [aside.animate([{ width: `${from}px` }, { width: `${to}px` }], timing)];
  // The unfolded contents ride the whole slide at their own width, so without this the closing edge
  // dragged a clipped copy of every row across the view and the chips only replaced it at the end
  // (user report, 2026-10-15: "se ve visible lo anterior"). They fade out over the first half of a
  // fold and in over the last two thirds of an unfold — a reversed slide reverses this too.
  const contents = aside.firstElementChild as HTMLElement | null;
  if (contents) {
    animations.push(
      contents.animate(
        opening
          ? [{ opacity: 0 }, { opacity: 0, offset: 0.3 }, { opacity: 1 }]
          : [{ opacity: 1 }, { opacity: 0, offset: 0.45 }, { opacity: 0 }],
        timing,
      ),
    );
  }
  const settle = () => {
    landed();
    // Landed folded: the chips take the place of contents that were faded out, so they come in
    // rather than appear. Landed open, the contents are already at full opacity.
    if (contents && aside.getBoundingClientRect().width <= SIDEBAR_COLLAPSED + 1) {
      contents.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: "ease-out" });
    }
  };
  return { animations, settle };
}

/** `defaultOpen` is the open one and only the open one: it's the group with work still in it, and
 * the reason the others fold is that merged and closed grow without bound (see `openGroups`). */
const PR_SECTIONS: { key: string; labelKey: TranslationKey; defaultOpen?: boolean }[] = [
  { key: "open", labelKey: "sidebar.openPRs", defaultOpen: true },
  { key: "draft", labelKey: "sidebar.draftPRs" },
  { key: "merged", labelKey: "sidebar.merged" },
  { key: "closed", labelKey: "sidebar.closed" },
];

/**
 * The project list, folded down to one chip per repository.
 *
 * What survives the fold is navigation and the one action that has no other way in from here:
 * everything else on a row — reveal, open in VS Code, move to another workspace — is a hover
 * action on a name, and there is no name to hover. Adding a repository stays because a folded
 * panel with no projects in it would otherwise be a dead end.
 */
function CollapsedProjects({
  sections,
  onAdd,
  onReorder,
  onDropAt,
}: {
  /** In panel order — pinned first, then each group, then the rest. */
  sections: SidebarSection[];
  onAdd: () => void;
  onReorder: (from: number, to: number) => void;
  /** Let go over another workspace: moves the repository there instead of reordering. */
  onDropAt: (from: number, event: PointerEvent) => boolean;
}) {
  const activeProjectId = useWorkspaceStore((s) => s.activeProjectId);
  const setActiveProject = useWorkspaceStore((s) => s.setActiveProject);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const listElement = useRef<HTMLElement | null>(null);
  const openProjectInit = useUiStore((s) => s.openProjectInit);
  const openCloneModal = useUiStore((s) => s.openCloneModal);
  const t = useT();

  // The same hold as the unfolded rows, writing the same `sort_order` — folding the panel changes
  // how the repositories are drawn, not what can be done to them. Folded they *are* equal squares,
  // so this one previews the way the app rail does, by sliding the chips it passes out of the way.
  const reorder = useHoldReorder(onReorder, { onDropAt });
  const drag = reorder.drag;

  return (
    <div
      ref={(el) => {
        reorder.listRef(el);
        listElement.current = el;
      }}
      className="flex flex-col items-center gap-1.5"
    >
      {/* The other workspaces, standing ready beside the rail while a chip is held. */}
      {drag && activeWorkspaceId && (
        <MoveDropStrip
          projectWorkspaceId={activeWorkspaceId}
          anchor={listElement.current?.closest("aside")?.getBoundingClientRect() ?? null}
        />
      )}
      {/* The chip's own colour, repeated in the tooltip. Folded down to 24px squares the projects
          are told apart by colour alone, so the label that names one should be carrying the same
          colour the eye followed to ask. */}
      {(() => {
        // Slots run over every chip in drawing order, groups or not — the hold finds them by
        // `data-reorder` wherever they sit, so wrapping a group's chips moves none of them.
        let at = 0;
        const chip = (project: Project) => (
          <CollapsedProjectChip
            key={project.id}
            project={project}
            at={at++}
            drag={drag}
            reorder={reorder}
            activeProjectId={activeProjectId}
            onSelect={setActiveProject}
          />
        );
        return sections.map((section) => {
          if (section.kind !== "group") return section.projects.map(chip);
          if (section.projects.length === 0) return null;
          // Folded, a group has no header to say where it starts and ends: its chips are wrapped
          // in a see-through band of the group's colour instead, round the chips and nothing else
          // (user, 2026-10-23: «que visualmente se envuelvan los grupos con un color»). 5px of band,
          // so the active chip's ring, 4px out, stays inside it.
          return (
            <div
              key={section.group.id}
              role="group"
              aria-label={section.group.name}
              className="flex flex-col items-center gap-1.5 rounded-[11px] p-[5px]"
              style={groupBandStyle(section.group)}
            >
              {section.projects.map(chip)}
            </div>
          );
        });
      })()}
      <Tooltip side="right" label={t("sidebar.addProject")}>
        <button
          onClick={onAdd}
          aria-label={t("sidebar.addProject")}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-dashed border-[var(--cf-border)] text-[var(--cf-text-muted)] hover:border-[var(--cf-accent)] hover:text-[var(--cf-accent)]"
        >
          <Plus size={13} />
        </button>
      </Tooltip>
      {/* Clone, between the two: the folded panel offers the same three ways in as the header
          of the unfolded one (2026-10-17), and the modal it opens is mounted either way. */}
      <Tooltip side="right" label={t("sidebar.cloneRepo")}>
        <button
          onClick={openCloneModal}
          data-tour="clone-repo-folded"
          aria-label={t("sidebar.cloneRepo")}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-dashed border-[var(--cf-border)] text-[var(--cf-text-muted)] hover:border-[var(--cf-accent)] hover:text-[var(--cf-accent)]"
        >
          <GitBranchPlus size={12} />
        </button>
      </Tooltip>
      {/* Under the "+", the user's placement (2026-09-26): the other way a repository gets into a
          folded panel — made rather than found. The same dashed square, because it is the same kind
          of control: an empty slot that becomes a project. */}
      <Tooltip side="right" label={t("scaffold.open")} description={t("scaffold.openHint")}>
        <button
          onClick={openProjectInit}
          data-tour="project-init-folded"
          aria-label={t("scaffold.open")}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-dashed border-[var(--cf-border)] text-[var(--cf-text-muted)] hover:border-[var(--cf-accent)] hover:text-[var(--cf-accent)]"
        >
          <Rocket size={12} />
        </button>
      </Tooltip>
    </div>
  );
}

/** A group's see-through band, folded or not: a tint of its hue and a hairline of the same. */
function groupBandStyle(group: SidebarGroup): CSSProperties {
  const tint = groupTint(group);
  return {
    background: `color-mix(in oklab, ${tint} 14%, transparent)`,
    boxShadow: `inset 0 0 0 1px color-mix(in oklab, ${tint} 34%, transparent)`,
  };
}

/**
 * The repair offered to a repository whose `.git` was deleted, wherever a row draws it.
 *
 * A hook rather than a component because the two rows that offer it — the unfolded one and the
 * folded rail's chip — have nothing in common but this: one draws a button in a strip of them, the
 * other *is* one button. Sharing the button would mean styling it from the outside; sharing the
 * behaviour costs nothing and keeps the two from drifting on the part that matters, which is the
 * confirmation.
 *
 * It is confirmed even though it destroys nothing, and that is deliberate: `git init` is one of the
 * few operations whose *effect* is invisible in the folder afterwards, so the dialog is where the
 * user gets told what will and will not happen to their files before it does.
 */
function useInitRepo(project: Project): { initializing: boolean; init: () => Promise<void> } {
  const initRepo = useMissingProjectsStore((s) => s.initRepo);
  const [initializing, setInitializing] = useState(false);
  const t = useT();

  const init = async () => {
    const ok = await confirmAction(
      t("common.initRepoConfirm", { path: project.local_path }),
      false,
      t("common.initRepo"),
    );
    if (!ok) return;
    setInitializing(true);
    try {
      await initRepo(project.local_path);
      // Said out loud because the folder looks identical afterwards — `.git` is hidden, and the
      // only visible change is a row that stopped being struck out.
      pushSuccessToast(t("common.initRepoDone", { name: project.name }));
    } catch (err) {
      pushErrorToast(String(err));
    } finally {
      // Unconditional, unlike `removeMissing` below: this row survives its own success.
      setInitializing(false);
    }
  };

  return { initializing, init };
}

/**
 * One repository as a 24px square, and the folded rail's answer to a folder that is gone.
 *
 * Its own component only because the verdict is a hook: `useProjectMissing` cannot be called from
 * inside the `.map` that used to draw these. What it buys beyond that is the chip keeping the same
 * rule as the unfolded row — a missing repository is not openable and not draggable, and the one
 * thing left on it is "take it off the list", which here *is* the chip rather than a control beside
 * it. There is no room beside it: the rail is one chip wide by definition.
 */
function CollapsedProjectChip({
  project,
  at,
  drag,
  reorder,
  activeProjectId,
  onSelect,
}: {
  project: Project;
  at: number;
  drag: HoldReorder["drag"];
  reorder: HoldReorder;
  activeProjectId: string | null;
  onSelect: (id: string) => void;
}) {
  const removeProject = useWorkspaceStore((s) => s.removeProject);
  const missing = useProjectMissing(project.local_path);
  const notARepo = useProjectNotARepo(project.local_path);
  // The folded rail's answer to a repository that is out in a window of its own: the chip becomes
  // the way to that window. There is no room here for a second control, so the rail offers only the
  // focus — detaching is done from the unfolded row, and re-attaching from the window itself.
  const detachedTo = useDetachedLabel("repo", project.id);
  const returning = useWindowReturn("repo", project.id);
  const focusWindow = useWindowStore((s) => s.focus);
  const { initializing, init } = useInitRepo(project);
  const [removing, setRemoving] = useState(false);
  const t = useT();
  const arrangement = useProjectArrangement(project);
  const detachRepo = useWindowStore((s) => s.detach);
  const openSettings = useUiStore((s) => s.openSettings);
  /** The chip's right-click — the unfolded row's menu, so folding the panel takes no verb away. */
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  const held = drag?.key === project.id;
  const offset = drag ? (held ? drag.dy : slotShift(at, drag)) : 0;
  // The repository everything on screen is about. Not one that lives in a window of its own: this
  // chip only focuses that window.
  const marked = !detachedTo && project.id === activeProjectId;
  // Files with uncommitted changes — the same count the unfolded row's `●n` shows (`ProjectBadges`):
  // the open repository's live status, every other one from the panel's periodic summary.
  const isActive = project.id === activeProjectId;
  const summaryChanged = useRepoSummaryStore((s) => s.byPath[project.local_path]?.changed ?? 0);
  const liveChanged = useRepoStore((s) =>
    isActive && s.status
      ? new Set([...s.status.staged, ...s.status.unstaged, ...s.status.untracked].map((f) => f.path)).size
      : null,
  );
  const changed = liveChanged ?? summaryChanged;
  const tile = marked && !held ? monogramActiveStyle(project.color) : monogramStyle(project.color);

  const removeMissing = async () => {
    if (!(await confirmAction(t("settings.removeProjectConfirm", { name: project.name })))) return;
    setRemoving(true);
    try {
      await removeProject(project.id, project.workspace_id);
    } catch (err) {
      pushErrorToast(String(err));
      setRemoving(false);
    }
  };

  // Before the missing branch and shaped like it, but the chip does the *other* thing: the folder
  // is still there and full of the user's files, so the one press this rail has room for is the
  // repair rather than the removal. Taking the project off the list stays available where there is
  // room to offer both — the unfolded row, and Settings.
  if (notARepo) {
    return (
      <Tooltip
        side="right"
        label={project.name}
        description={`${t("sidebar.projectNotARepo", { path: project.local_path })} ${t(
          "sidebar.initProject",
        )}`}
        disabled={drag !== null}
        leading={<Unlink size={12} className="shrink-0 text-[var(--cf-text-muted)]" />}
      >
        <button
          onClick={() => void init()}
          disabled={initializing}
          aria-label={`${project.name} — ${t("common.initRepo")}`}
          style={riseDelay(at)}
          className="cf-rise relative flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-dashed border-[var(--cf-border)] text-[var(--cf-text-muted)] transition-colors hover:border-[var(--cf-accent)] hover:text-[var(--cf-accent)] disabled:opacity-40"
        >
          {initializing ? <Loader2 size={12} className="animate-spin" /> : <Unlink size={12} />}
        </button>
      </Tooltip>
    );
  }

  if (missing) {
    return (
      <Tooltip
        side="right"
        label={project.name}
        // Folded, the tooltip is the only prose the rail has. It carries the whole story, because
        // the square underneath can only say "not this one" — and clicking it removes a project,
        // which is not something to leave a user guessing at.
        description={`${t("sidebar.projectMissing", { path: project.local_path })} ${t(
          "sidebar.removeMissingProject",
        )}`}
        disabled={drag !== null}
        leading={<FolderX size={12} className="shrink-0 text-[var(--cf-text-muted)]" />}
      >
        <button
          onClick={() => void removeMissing()}
          disabled={removing}
          aria-label={`${project.name} — ${t("sidebar.removeMissingProject")}`}
          style={riseDelay(at)}
          className="cf-rise relative flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-dashed border-[var(--cf-border)] text-[var(--cf-text-muted)] transition-colors hover:border-[var(--cf-danger)] hover:text-[var(--cf-danger)] disabled:opacity-40"
        >
          {removing ? <Loader2 size={12} className="animate-spin" /> : <FolderX size={12} />}
        </button>
      </Tooltip>
    );
  }

  return (
    // A full-width row around the chip, so the marker can stand on the rail's own left edge — a
    // fixed distance from the chip would drift off it once a scrollbar narrows the column.
    <div className="relative flex w-full justify-center">
      {/* Hidden while anything is being dragged: the chips are moving, and a bar sliding after the
          open one would be a second thing travelling across the rail. */}
      {marked && !drag && (
        <ActiveMarker layoutId="cf-repo-marker-rail" color={monogramMarkColor(project.color)} className="-left-0.5 inset-y-1" />
      )}
      <Tooltip
        side="right"
        label={project.name}
        description={`${changed > 0 ? `${t("sidebar.badgeChanged", { n: changed })} · ` : ""}${
          detachedTo ? t("windows.focusWindow") : t("sidebar.reorderHint")
        }`}
        // A label naming the chip under the pointer is a label about the wrong thing while
        // that chip is being moved, and it would sit across the rail being rearranged.
        disabled={drag !== null}
        leading={
          <span
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ background: project.color }}
          />
        }
      >
        <button
          data-reorder={project.id}
          onPointerDown={(e) => reorder.beginHold(e, at, project.id)}
          onContextMenu={(event) => {
            event.preventDefault();
            setMenu({ x: event.clientX, y: event.clientY });
          }}
          onClick={() => {
            if (reorder.swallowsClick()) return;
            if (detachedTo) {
              void focusWindow(detachedTo);
              return;
            }
            onSelect(project.id);
          }}
          aria-label={
            detachedTo ? `${project.name} — ${t("windows.inOtherWindow")}` : project.name
          }
          aria-current={marked ? "true" : undefined}
          style={{
            ...riseDelay(at),
            ...tile,
            // The lift's ring and shadow, composed into the tile's own box-shadow — as classes
            // they lost to it, the same way the active ring did (see `monogramActiveStyle`).
            ...(held && { boxShadow: `${tile.boxShadow}, 0 0 0 2px var(--cf-accent), var(--cf-shadow)` }),
            ...(drag && {
              transform: `translateY(${offset}px)${held ? " scale(1.12)" : ""}`,
            }),
          }}
          className={`cf-rise relative flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-[11px] font-bold tracking-[0.02em] ${
            // The held chip is pinned to the pointer and must not ease anywhere; the ones
            // sliding aside must. See the same split in `AppRail`.
            held
              ? "z-10 cursor-grabbing"
              : drag
                ? "transition-transform duration-150 ease-out"
                : "transition-[box-shadow,opacity]"
          } ${marked || held ? "" : "opacity-70 hover:opacity-100"}`}
        >
          {/* Keyed by the return, so a repository that comes back twice in a row drops in
              twice — see `ReturnBurst`. */}
          <span key={returning?.id ?? "rest"} className={returning ? "cf-return-land" : undefined}>
            {monogram(project.name)}
          </span>
          {returning && (
            <ReturnBurst
              side="right"
              tone={project.color}
              label={t("windows.returned", { name: project.name })}
              leading={<RepoMark project={project} />}
            />
          )}
          {reorder.arming === project.id && <HoldProgress shape="ring" />}
          {/* Uncommitted changes: a dot on the chip's top-right corner — or its bottom-right one
              when the corner is taken by the "in another window" mark. */}
          {changed > 0 && (
            <span
              aria-hidden
              className={`pointer-events-none absolute -right-0.5 h-2 w-2 rounded-full bg-[var(--cf-warning)] shadow-[0_0_0_1.5px_rgba(0,0,0,0.35)] ${
                detachedTo ? "-bottom-0.5" : "-top-0.5"
              }`}
            />
          )}
          {/* The rail is one chip wide, so the mark has to sit on the chip itself. A statement,
              not a control: the chip underneath already goes to that window. */}
          {detachedTo && (
            <span
              aria-hidden
              className="pointer-events-none absolute -right-1 -top-1 flex h-3 w-3 items-center justify-center rounded-[3px] border border-[var(--cf-accent)] bg-[var(--cf-surface)] text-[var(--cf-accent)]"
            >
              <ArrowUpRight size={8} />
            </span>
          )}
        </button>
      </Tooltip>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          heading={project.name}
          items={projectMenuItems({
            project,
            broken: false,
            detached: detachedTo !== null,
            t,
            onOpen: () => onSelect(project.id),
            onDetach: () => {
              void detachRepo("repo", project.id, project.name).then((moved) => {
                if (moved && marked) onSelect("");
              });
            },
            onFocusWindow: () => detachedTo && void focusWindow(detachedTo),
            onReveal: () =>
              void revealInFileManager(project.local_path).catch((e: unknown) => pushErrorToast(String(e))),
            onCopyPath: () => {
              void navigator.clipboard
                .writeText(project.local_path)
                .then(() => pushSuccessToast(t("common.copied")))
                .catch((e: unknown) => pushErrorToast(String(e)));
            },
            onSettings: () => openSettings("projects"),
            onRemove: () => void removeMissing(),
            onOpenTerminal: () => openTerminalIn(project.id, project.local_path),
            ...arrangement.extras,
          })}
          onClose={() => setMenu(null)}
        />
      )}
      {arrangement.moveOpen && <MoveProjectModal project={project} onClose={arrangement.closeMove} />}
    </div>
  );
}

/**
 * «Abrir terminal» from a repository's menu: a new shell in the dock, in that repository's folder, with
 * the dock showing that repository's terminals — whichever one is open in the view above.
 */
function openTerminalIn(projectId: string, path: string) {
  const terminals = useTerminalStore.getState();
  terminals.setDockProject(projectId);
  terminals.showDock("terminal");
  void terminals.openNew(projectId, path).catch((e: unknown) => pushErrorToast(String(e)));
}

function StashesSection() {
  const fold = useSectionFold("stashes");
  const stashes = useRepoStore((s) => s.stashes);
  const stashSave = useRepoStore((s) => s.stashSave);
  const stashApply = useRepoStore((s) => s.stashApply);
  const stashPop = useRepoStore((s) => s.stashPop);
  const stashDrop = useRepoStore((s) => s.stashDrop);
  const renameStash = useRepoStore((s) => s.renameStash);
  const [showInput, setShowInput] = useState(false);
  const [message, setMessage] = useState("");
  const [viewingStash, setViewingStash] = useState<StashInfo | null>(null);
  const [renamingIndex, setRenamingIndex] = useState<number | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const t = useT();
  // Keyed on the repository, not on the array: `refreshStashes` allocates a new one on every
  // filesystem-watcher tick, and resetting on that would fold the list back to ten while the user is
  // reading it. See `useIncremental`.
  const repoPath = useRepoStore((s) => s.repoPath);
  const stashWindow = useIncremental(stashes.length, repoPath);

  const commitRename = async () => {
    if (renamingIndex === null) return;
    const value = renameValue.trim();
    setRenamingIndex(null);
    if (value) await renameStash(renamingIndex, value);
  };

  return (
    <CollapsibleSection
      {...fold}
      icon={Archive}
      title={`${t("sidebar.stashes")} (${stashes.length})`}
      action={({ open, expand }) => (
        <button
          // Same as the branch form: collapsed, the input isn't mounted, so "+" has to unfold
          // the section before it can mean anything.
          onClick={() => {
            expand();
            setShowInput(open ? !showInput : true);
          }}
          className="flex h-[22px] w-[22px] items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
          title={t("sidebar.stashCurrentChanges")}
        >
          <Plus size={14} />
        </button>
      )}
    >
      {showInput && (
        <div className="mb-1.5 flex items-center gap-1">
          <input
            autoFocus
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={async (e) => {
              if (e.key === "Enter") {
                await stashSave(message || undefined, true);
                setMessage("");
                setShowInput(false);
              } else if (e.key === "Escape") {
                setShowInput(false);
              }
            }}
            placeholder={t("sidebar.stashMessage")}
            className="flex-1 rounded-md border border-[var(--cf-border)] bg-transparent px-1.5 py-0.5 text-[12px] outline-none focus:border-[var(--cf-accent)]"
          />
          <button
            onClick={async () => {
              await stashSave(message || undefined, true);
              setMessage("");
              setShowInput(false);
            }}
            className="text-[var(--cf-accent)]"
          >
            <Check size={13} />
          </button>
        </div>
      )}

      <div className="space-y-0.5">
        {stashes.slice(0, stashWindow.shown).map((s, at) =>
          renamingIndex === s.index ? (
            <div key={s.index} className="flex items-center gap-1 px-1.5 py-0.5">
              <input
                autoFocus
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={async (e) => {
                  if (e.key === "Enter") await commitRename();
                  else if (e.key === "Escape") setRenamingIndex(null);
                }}
                onBlur={commitRename}
                className="flex-1 rounded-md border border-[var(--cf-border)] bg-transparent px-1.5 py-0.5 text-[13px] outline-none focus:border-[var(--cf-accent)]"
              />
            </div>
          ) : (
            <div
              key={s.index}
              onClick={() => setViewingStash(s)}
              style={pageDelay(at)}
              className="cf-rise group flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[13px] hover:bg-[var(--cf-hover)]"
            >
              <span className="flex-1 truncate text-[var(--cf-text-muted)]">{s.message}</span>
              <button
                title={t("sidebar.viewStash")}
                onClick={(e) => {
                  e.stopPropagation();
                  setViewingStash(s);
                }}
                className="hidden text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)] group-hover:block"
              >
                <Eye size={12} />
              </button>
              <button
                title={t("sidebar.renameStash")}
                onClick={(e) => {
                  e.stopPropagation();
                  setRenameValue(s.message);
                  setRenamingIndex(s.index);
                }}
                className="hidden text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)] group-hover:block"
              >
                <Pencil size={12} />
              </button>
              <button
                title={t("sidebar.apply")}
                onClick={(e) => {
                  e.stopPropagation();
                  stashApply(s.index);
                }}
                className="hidden text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)] group-hover:block"
              >
                <Check size={12} />
              </button>
              <button
                title={t("sidebar.pop")}
                onClick={(e) => {
                  e.stopPropagation();
                  stashPop(s.index);
                }}
                className="hidden text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)] group-hover:block"
              >
                <Undo2 size={12} />
              </button>
              <button
                title={t("sidebar.drop")}
                // The confirmation for this (and for apply/pop) lives in the store, so it can't be
                // skipped by a caller that doesn't know to ask.
                onClick={(e) => {
                  e.stopPropagation();
                  stashDrop(s.index);
                }}
                className="hidden text-[var(--cf-text-muted)] hover:text-[var(--cf-danger)] group-hover:block"
              >
                <Trash2 size={12} />
              </button>
            </div>
          ),
        )}
        <ShowMoreRow hidden={stashWindow.hidden} onClick={stashWindow.more} />
        {stashes.length === 0 && !showInput && (
          <p className="px-1.5 text-[12px] text-[var(--cf-text-muted)]">{t("sidebar.noStashes")}</p>
        )}
      </div>
      {viewingStash && <StashDiffModal stash={viewingStash} onClose={() => setViewingStash(null)} />}
    </CollapsibleSection>
  );
}

function RemoteBranchesSection({ branches }: { branches: BranchInfo[] }) {
  const fold = useSectionFold("remoteBranches");
  const checkoutRemoteBranch = useRepoStore((s) => s.checkoutRemoteBranch);
  const checkoutDetached = useRepoStore((s) => s.checkoutDetached);
  const checkingOutBranch = useRepoStore((s) => s.checkingOutBranch);
  const remoteOp = useRepoStore((s) => s.remoteOp);
  const deleteRemoteBranch = useGitToolsStore((s) => s.deleteRemoteBranch);
  const remoteBranches = branches.filter((b) => b.is_remote);
  const t = useT();
  const repoPath = useRepoStore((s) => s.repoPath);
  // Above the early return: hook order has to be the same on every render.
  const remoteWindow = useIncremental(remoteBranches.length, repoPath);
  if (remoteBranches.length === 0) return null;

  return (
    <CollapsibleSection {...fold} icon={Cloud} title={`${t("sidebar.remoteBranches")} (${remoteBranches.length})`}>
      <div className="space-y-0.5">
        {remoteBranches.slice(0, remoteWindow.shown).map((b, at) => {
          const isCheckingOut = checkingOutBranch === b.name;
          return (
            <div
              key={b.name}
              style={pageDelay(at)}
              className="cf-rise group flex items-center gap-1.5 truncate rounded-md px-1.5 py-0.5 text-[13px] text-[var(--cf-text-muted)]"
            >
              {isCheckingOut ? (
                <Loader2 size={10} className="shrink-0 animate-spin" />
              ) : (
                <CircleDot size={10} className="shrink-0 opacity-20" />
              )}
              <span className="flex-1 min-w-0 truncate">{b.name}</span>
              <button
                title={t("sidebar.checkoutLocally")}
                disabled={checkingOutBranch !== null}
                onClick={() => checkoutRemoteBranch(b.name)}
                className="hidden shrink-0 text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)] group-hover:block"
              >
                <GitBranchPlus size={12} />
              </button>
              <button
                title={t("sidebar.checkoutDetached")}
                disabled={checkingOutBranch !== null}
                onClick={() => checkoutDetached(b.name)}
                className="hidden shrink-0 text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)] group-hover:block"
              >
                <Unlink size={12} />
              </button>
              {/* Deletes the branch *on the remote* — confirmed in the store, naming the remote, and
                  refused for a name a branch lock covers. */}
              {!b.name.endsWith("/HEAD") && (
                <button
                  title={t("remoteBranch.delete")}
                  disabled={checkingOutBranch !== null || remoteOp !== null}
                  onClick={() => void deleteRemoteBranch(b.name)}
                  className="hidden shrink-0 text-[var(--cf-text-muted)] hover:text-[var(--cf-danger)] group-hover:block"
                >
                  <Trash2 size={12} />
                </button>
              )}
            </div>
          );
        })}
        <ShowMoreRow hidden={remoteWindow.hidden} onClick={remoteWindow.more} />
      </div>
    </CollapsibleSection>
  );
}

function RemoteUrlEditModal({
  name,
  currentUrl,
  onClose,
}: {
  name: string;
  currentUrl: string;
  onClose: () => void;
}) {
  const setRemoteUrl = useRepoStore((s) => s.setRemoteUrl);
  const [draft, setDraft] = useState(currentUrl);
  const [saving, setSaving] = useState(false);
  const t = useT();

  const confirm = async () => {
    if (!draft.trim() || draft.trim() === currentUrl) {
      onClose();
      return;
    }
    setSaving(true);
    try {
      await setRemoteUrl(name, draft.trim());
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 pt-24" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-[420px] rounded-[14px] border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-5 shadow-[var(--cf-shadow-modal)]"
      >
        <h3 className="mb-3 text-[15px] font-semibold">
          {t("sidebar.changeRemoteUrl")} — {name}
        </h3>

        <label className="mb-1 block text-[12px] font-medium text-[var(--cf-text-muted)]">{t("sidebar.current")}</label>
        <div className="mb-3 overflow-x-auto rounded-md bg-[var(--cf-hover)] px-2 py-1.5">
          <p className="whitespace-nowrap font-mono text-[12px] text-[var(--cf-text-muted)]">{currentUrl}</p>
        </div>

        <label className="mb-1 block text-[12px] font-medium text-[var(--cf-text-muted)]">{t("sidebar.newUrl")}</label>
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void confirm();
            if (e.key === "Escape") onClose();
          }}
          className={fieldClass({ className: "mb-4 w-full overflow-x-auto font-mono" })}
        />

        <div className="flex justify-end gap-2">
          <button
            onClick={onClose}
            className={buttonClass({ variant: "ghost" })}
          >
            {t("common.cancel")}
          </button>
          <button
            onClick={confirm}
            disabled={saving || !draft.trim()}
            className={buttonClass({ variant: "primary" })}
          >
            {saving ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
            {t("common.confirm")}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * `git remote add`, from the remotes section. Name and URL, checked as they are typed — a name git
 * would refuse, one already taken, a URL that is plainly not one — so the confirm button is only
 * reachable with something `add_remote` will take. `origin` is offered when the repository does not
 * have one yet, which is the case this form mostly exists for: a project started locally that now
 * needs somewhere to be pushed.
 */
function AddRemoteModal({ onClose }: { onClose: () => void }) {
  const remotes = useRepoStore((s) => s.remotes);
  const addRemote = useRepoStore((s) => s.addRemote);
  const [name, setName] = useState(remotes.some((r) => r.name === "origin") ? "" : "origin");
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const t = useT();

  const trimmedName = name.trim();
  const trimmedUrl = url.trim();
  const nameProblem =
    trimmedName && !isValidRemoteName(trimmedName)
      ? t("remote.nameInvalid")
      : remotes.some((r) => r.name === trimmedName)
        ? t("remote.nameTaken")
        : null;
  const urlProblem = trimmedUrl && !looksLikeGitUrl(trimmedUrl) ? t("remote.urlInvalid") : null;
  const ready = !!trimmedName && !!trimmedUrl && !nameProblem && !urlProblem && !saving;

  const confirm = async () => {
    if (!ready) return;
    setSaving(true);
    try {
      if (await addRemote(trimmedName, trimmedUrl)) onClose();
    } finally {
      setSaving(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") void confirm();
    if (e.key === "Escape") onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 pt-24" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-[420px] rounded-[14px] border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-5 shadow-[var(--cf-shadow-modal)]"
      >
        <h3 className="mb-3 text-[15px] font-semibold">{t("sidebar.addRemote")}</h3>

        <label className="mb-1 block text-[12px] font-medium text-[var(--cf-text-muted)]">
          {t("sidebar.remoteName")}
        </label>
        <input
          autoFocus
          value={name}
          spellCheck={false}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={onKeyDown}
          className={fieldClass({ className: "w-full font-mono" })}
        />
        {nameProblem && <p className="pt-1 text-[11px] text-[var(--cf-danger)]">{nameProblem}</p>}

        <label className="mb-1 mt-3 block text-[12px] font-medium text-[var(--cf-text-muted)]">
          {t("sidebar.remoteUrlLabel")}
        </label>
        <input
          value={url}
          spellCheck={false}
          placeholder="https://example.com/owner/repo.git"
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={onKeyDown}
          className={fieldClass({ className: "w-full font-mono" })}
        />
        {urlProblem && <p className="pt-1 text-[11px] text-[var(--cf-danger)]">{urlProblem}</p>}

        <div className="mt-4 flex justify-end gap-2">
          <button onClick={onClose} className={buttonClass({ variant: "ghost" })}>
            {t("common.cancel")}
          </button>
          <button onClick={() => void confirm()} disabled={!ready} className={buttonClass({ variant: "primary" })}>
            {saving ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
            {t("sidebar.addRemote")}
          </button>
        </div>
      </div>
    </div>
  );
}

function RemoteUrlSection() {
  const fold = useSectionFold("remoteUrl");
  const remotes = useRepoStore((s) => s.remotes);
  const removeRemote = useRepoStore((s) => s.removeRemote);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const t = useT();

  const editingRemote = remotes.find((r) => r.name === editing);

  // Shown with no remotes too — that is exactly when "+" is needed — and then it is only its header
  // and that button, per the rule that an empty state is its buttons.
  return (
    <>
      <CollapsibleSection
        {...fold}
        icon={Cloud}
        title={t("sidebar.remoteUrl")}
        action={({ expand }) => (
          <button
            onClick={() => {
              expand();
              setAdding(true);
            }}
            className="flex h-[22px] w-[22px] items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
            title={t("sidebar.addRemote")}
          >
            <Plus size={14} />
          </button>
        )}
      >
        <div className="space-y-0.5">
          {remotes.map((r, at) => (
            <div
              key={r.name}
              style={riseDelay(at)}
              className="cf-rise group flex items-center gap-1.5 rounded-md px-1.5 py-1 leading-none text-[13px] hover:bg-[var(--cf-hover)]"
            >
              <span className="shrink-0 font-medium leading-none text-[var(--cf-text-muted)]">{r.name}</span>
              <span className="flex-1 truncate font-mono text-[12px] leading-none text-[var(--cf-text-muted)]">
                {r.url}
              </span>
              <button
                title={t("sidebar.changeRemoteUrl")}
                onClick={() => setEditing(r.name)}
                className="hidden shrink-0 text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)] group-hover:block"
              >
                <Pencil size={12} />
              </button>
              <button
                title={t("sidebar.removeRemote")}
                // Confirmed in the store: the remote-tracking branches go with it.
                onClick={() => void removeRemote(r.name)}
                className="hidden shrink-0 text-[var(--cf-text-muted)] hover:text-[var(--cf-danger)] group-hover:block"
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
        </div>

        {editingRemote && (
          <RemoteUrlEditModal name={editingRemote.name} currentUrl={editingRemote.url} onClose={() => setEditing(null)} />
        )}
      </CollapsibleSection>
      {/* Outside the section's children, which are not mounted while it is folded. */}
      {adding && <AddRemoteModal onClose={() => setAdding(false)} />}
    </>
  );
}

const PR_STATUS_ICON: Record<string, typeof CircleDot> = {
  open: GitPullRequest,
  draft: GitPullRequest,
  merged: GitMerge,
  closed: Archive,
};

// A stable reference so the "no PRs loaded yet" fallback doesn't allocate a new array on
// every selector read — Zustand's snapshot check treats a fresh `[]` as "changed" forever,
// which spins the component into an infinite re-render loop.
const EMPTY_PRS: PullRequestSummary[] = [];

type LinkState =
  | { status: "checking" }
  | { status: "linked" }
  | { status: "needsToken"; provider: VcsProvider; identifier: string }
  | { status: "notDetected" };

// Which PR hosts have a saved token — decides whether a repo whose host couldn't be
// auto-detected can still be linked manually, and to which provider(s)/host(s).
interface HostingState {
  /** Connected Azure DevOps organizations (empty if none have a saved PAT). */
  ado: string[];
  /** Configured GitHub connections (github.com and/or Enterprise hosts). */
  github: GithubConnection[];
  /** Configured GitLab connections (gitlab.com and/or self-managed instances). */
  gitlab: GitlabConnection[];
  /** Configured Bitbucket connections, one per workspace. */
  bitbucket: BitbucketConnection[];
}

function PullRequestsSection({ project }: { project: Project }) {
  const fold = useSectionFold("pullRequests");
  const t = useT();
  /** What the panel's five-minute poll found open on the host (`repoSummaryStore`) — the heading's
   *  count while the section is folded, so a pull request opened elsewhere is announced by
   *  something; unfolding the section is "seen". */
  const polled = useRepoSummaryStore((s) => s.prsByProject[project.id]);
  useEffect(() => {
    if (fold.open) useRepoSummaryStore.getState().markPrsSeen(project.id);
  }, [fold.open, project.id, polled?.count]);
  const prs = usePrStore((s) => s.prsByProject[project.id] ?? EMPTY_PRS);
  const loading = usePrStore((s) => s.loadingProjectId === project.id);
  const loadError = usePrStore((s) => s.loadErrorByProject[project.id]);
  const loadPullRequests = usePrStore((s) => s.loadPullRequests);
  const loadMorePullRequests = usePrStore((s) => s.loadMorePullRequests);
  const ensurePrScope = usePrStore((s) => s.ensurePrScope);
  // How far the host's list has been read, per scope: open pull requests load with the section,
  // merged and closed ones when one of their groups is unfolded, and each pages on from there.
  const openPages = usePrStore((s) => s.prPagesByProject[project.id]?.open);
  const closedPages = usePrStore((s) => s.prPagesByProject[project.id]?.closed);
  // The row tinted is the pull request of *this* repository that the assistant is showing — its
  // tab names the project, so another repository's "#42" can never light this one's up.
  const shownPrId = useVisiblePrId(project.id);
  const openPr = (pr: PullRequestSummary) => useAiPanelStore.getState().open({ kind: "pr", projectId: project.id, pr });
  const openSettings = useUiStore((s) => s.openSettings);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const [hosting, setHosting] = useState<HostingState | undefined>(undefined);
  const [showConnect, setShowConnect] = useState<false | VcsProvider>(false);
  const [showCreatePr, setShowCreatePr] = useState(false);
  const [prMenu, setPrMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  /** Which status groups the user has folded or unfolded. Only the ones they've touched are in
   * here; the rest fall back to `PR_SECTIONS`, where merged and closed start folded on purpose —
   * a repository with a long history has dozens of them, and listing them all pushed the sections
   * below Pull Requests off the sidebar entirely. The count stays in each header, so a folded
   * group still answers "how many", which is the question most of the time. */
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  /** Takes what the group is *showing* rather than reading the record: a group that is open by
   * default has no entry to negate, so `!openGroups[key]` would re-open it on the first click. */
  const toggleGroup = (key: string, open: boolean) => setOpenGroups((g) => ({ ...g, [key]: !open }));
  /** How many rows each status group has been asked to show. Alongside `openGroups` and for the same
   *  reason: it is a decision the user made about a group, and folding the section around it should not
   *  undo it. Absent means the first page.
   *
   *  Here rather than inside an extracted group component, so it also survives the whole section
   *  folding — which unmounts all four groups but not this. It needs no repository key: this section is
   *  mounted only while its project is active, so the counters die on a project switch for free. */
  const [shownByGroup, setShownByGroup] = useState<Record<string, number>>({});
  /** Takes what the group is *showing* rather than reading the record, exactly as `toggleGroup` does —
   *  a group still on its first page has no entry to add to. */
  const revealMore = (key: string, shown: number) =>
    setShownByGroup((g) => ({ ...g, [key]: shown + PAGE }));
  /**
   * Whether this section has been unfolded yet — and therefore whether it is allowed to run.
   *
   * The thing being avoided is one call, not four. Of what this section starts on mount, the two
   * connection reads and `autoLinkProject` are local — `getSetting` against SQLite and a libgit2
   * read of the repo's own remote URLs (see `auto_link_project`, which isn't even async). The one
   * that leaves the machine is the pull-request listing: a round trip to GitHub / Azure DevOps / GitLab,
   * on every repository you click, whether or not anyone was going to look at the answer. That is
   * what made this the slow part of opening a repo — and on a rate-limited host, the expensive one.
   *
   * Folding the section isn't enough on its own: `CollapsibleSection` only stops rendering its
   * children, and every one of those calls is started by an effect *here*, in a component that
   * stays mounted regardless. So the fold is now the gate — nothing runs while the section is
   * folded, and unfolding it is what starts the work.
   *
   * Open by default since 2026-10-10, like every section in this panel, and the fold is remembered
   * (`sidebarFoldStore`): the user who folds this once keeps the trade below on every repository
   * after it; the one who leaves it open gets the list as each repository opens.
   *
   * What that costs, stated plainly because nothing else in the app covers it: a pull request
   * opened on the host while you weren't looking is now announced by nothing until you unfold
   * this. The notification bell only fires on runs *this app* started (see `jobsStore.run`), and
   * the "waiting on you" list in the AI panel is built from the PRs you have already opened here —
   * neither goes and asks the host what is new. That is the trade this section was folded to make.
   */
  const [activated, setActivated] = useState(false);
  // One-way: folding it again doesn't un-fetch what has already been fetched, and re-opening it
  // should show that rather than start over. Set during render, not in an effect: open on arrival
  // is now the usual case, and an effect would start the fetch a frame late on every repository.
  if (fold.open && !activated) setActivated(true);

  const initiallyLinked = Boolean(
    (project.ado_org && project.ado_project && project.ado_repo_id) ||
      (project.github_owner && project.github_repo) ||
      project.gitlab_project ||
      (project.bitbucket_workspace && project.bitbucket_repo),
  );
  const [linkState, setLinkState] = useState<LinkState>(
    initiallyLinked ? { status: "linked" } : { status: "checking" },
  );

  useEffect(() => {
    if (!activated) return;
    let cancelled = false;
    (async () => {
      const ado = await loadAdoConnections().catch(() => []);
      const github = await loadGithubConnections().catch(() => []);
      const gitlab = await loadGitlabConnections().catch(() => []);
      const bitbucket = await loadBitbucketConnections().catch(() => []);
      if (!cancelled) setHosting({ ado: ado.map((c) => c.org), github, gitlab, bitbucket });
    })();
    return () => {
      cancelled = true;
    };
  }, [activated]);

  // Tries to derive the PR host — Azure DevOps org/project/repo, GitHub owner/repo, or a GitLab
  // project path — straight from this repo's own remote URL. Git already knows where the repo
  // lives, so there's no reason to make the user pick it again.
  const runAutoDetect = async (cancelledRef: { current: boolean }) => {
    try {
      const result = await autoLinkProject(project.id);
      if (cancelledRef.current) return;
      if (result.status === "Linked") {
        setLinkState({ status: "linked" });
        // The refreshed row, not just the flag. `auto_link_project` has written this project's
        // link columns in the database and hands the updated `Project` straight back — and until
        // now it was thrown away, so the copy in `workspaceStore` went on saying "not linked"
        // until the next full `loadProjects`. That was invisible while nothing rendered off those
        // columns; the Pipelines tab does, so a discarded row here is a tab that never appears.
        useWorkspaceStore.getState().patchProject(result.project);
      }
      else if (result.status === "NeedsToken")
        setLinkState({ status: "needsToken", provider: result.provider, identifier: result.identifier });
      else setLinkState({ status: "notDetected" });
    } catch {
      if (!cancelledRef.current) setLinkState({ status: "notDetected" });
    }
  };

  useEffect(() => {
    if (!activated) return;
    if (initiallyLinked) {
      setLinkState({ status: "linked" });
      return;
    }
    const cancelledRef = { current: false };
    void runAutoDetect(cancelledRef);
    return () => {
      cancelledRef.current = true;
    };
  }, [project.id, activated]);

  useEffect(() => {
    if (!activated) return;
    if (linkState.status === "linked") void loadPullRequests(project.id);
  }, [linkState.status, project.id, activated]);

  // Merged and closed pull requests are read only once one of their groups is unfolded: they are
  // history, and a busy repository has pages of it nobody asked to see. A refresh forgets how far
  // they had been read, so an unfolded group reads them again by itself.
  const finishedWanted = Boolean(openGroups.merged || openGroups.closed);
  const finishedRead = closedPages !== undefined;
  useEffect(() => {
    if (!activated || linkState.status !== "linked" || !finishedWanted || finishedRead) return;
    void ensurePrScope(project.id, "closed");
  }, [activated, linkState.status, finishedWanted, finishedRead, project.id, ensurePrScope]);

  // Re-detect when Settings closes: a token/connection may have just been added there, so the
  // repo should bind to its host on its own — no manual "connect" click and no switching away
  // and back to trigger it.
  const wasSettingsOpen = useRef(settingsOpen);
  useEffect(() => {
    const justClosed = wasSettingsOpen.current && !settingsOpen;
    // Tracked whether or not the section is awake, so the *next* close is still read as an edge
    // rather than as "settings were never open".
    wasSettingsOpen.current = settingsOpen;
    // A folded section has nothing to re-detect for: it hasn't detected anything yet, and the
    // moment it is unfolded the effect above runs auto-detect against whatever Settings just left
    // behind. Nothing is lost by sitting this one out.
    if (!activated) return;
    if (!justClosed || linkState.status === "linked") return;
    const ref = { current: false };
    (async () => {
      const ado = await loadAdoConnections().catch(() => []);
      const github = await loadGithubConnections().catch(() => []);
      const gitlab = await loadGitlabConnections().catch(() => []);
      const bitbucket = await loadBitbucketConnections().catch(() => []);
      if (ref.current) return;
      setHosting({ ado: ado.map((c) => c.org), github, gitlab, bitbucket });
      await runAutoDetect(ref);
    })();
    return () => {
      ref.current = true;
    };
  }, [settingsOpen]);

  const onConnected = () => {
    setLinkState({ status: "linked" });
    void loadPullRequests(project.id);
    // A credential has just been saved, so the connection lists have changed — and the Pipelines
    // tab is drawn from them. Without this it would not appear until the next launch.
    void useVcsConnectionsStore.getState().refresh();
    // And the link columns have changed too: the connect modals call `linkProject*` before this
    // runs. Re-reading the workspace's projects is the cheapest way to pick that up here, since
    // the modals don't hand back the updated row the way `auto_link_project` does.
    const workspaceId = project.workspace_id;
    void useWorkspaceStore.getState().loadProjects(workspaceId);
  };

  // The "planet" shortcut — open this repo's home page on its host (GitHub / Azure DevOps) in
  // the browser. The backend derives the URL from the repo's actual remote.
  const openRepo = async () => {
    try {
      await openRepoInBrowser(project.id);
    } catch (e) {
      pushErrorToast(String(e));
    }
  };

  /**
   * The header's own buttons, which live in the *collapsed* header too and so must not wait on
   * anything the fold is gating.
   *
   * Folding the section took these away with it, which was never the point: "open this repo on its
   * host" reads the remote in the backend and "create a pull request" only needs the repository —
   * neither is the round trip this section was folded to avoid, and both used to be one click from
   * a repo you had just opened. Refresh is the exception and is only offered once there is a list
   * to refresh.
   */
  const headerAction = ({ expand }: { expand: () => void }) => (
    <div className="flex items-center gap-1.5">
      <button
        onClick={() => {
          // Unfolds as part of the same click — the modal it opens is rendered among the
          // children, which a folded section doesn't mount. See `CollapsibleSection.action`.
          expand();
          setShowCreatePr(true);
        }}
        title={t("createPr.title")}
        className="text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)]"
      >
        <Plus size={12} />
      </button>
      <button
        onClick={openRepo}
        title={t("sidebar.openRepoInBrowser")}
        className="text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)]"
      >
        <Globe size={11} />
      </button>
      {activated && (
        <button
          onClick={() => void loadPullRequests(project.id)}
          disabled={loading}
          title={t("sidebar.refreshPrs")}
          className="text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)] disabled:opacity-50"
        >
          <RefreshCw size={11} className={loading ? "animate-spin" : undefined} />
        </button>
      )}
    </div>
  );

  if (hosting === undefined || linkState.status === "checking") {
    return (
      // `initiallyLinked` is the whole reason the header can be decided here: it reads fields
      // already on the `project` row, so a repository that is *known* to have a host keeps its
      // buttons without this section having asked anyone anything. One that isn't gets the bare
      // header it would have got anyway — offering "create a pull request" on a repo with no host
      // is how you find out it has no host, via an error.
      <CollapsibleSection
        icon={GitPullRequest}
        title={t("sidebar.pullRequests")}
        {...fold}
        action={initiallyLinked ? headerAction : undefined}
      >
        <SkeletonRows count={2} className="p-0" />
        {/* Mounted here as well as in the linked branch: the "+" above is reachable before this
            section has finished waking up, and the modal it opens has to survive the branch
            flipping under it once the list lands. */}
        {showCreatePr && (
          <CreatePrModal
            project={project}
            onClose={() => setShowCreatePr(false)}
            onCreated={openPr}
          />
        )}
      </CollapsibleSection>
    );
  }

  if (linkState.status === "needsToken") {
    const provider = linkState.provider;
    return (
      <CollapsibleSection {...fold} icon={GitPullRequest} title={t("sidebar.pullRequests")}>
        <p className="px-1.5 text-[12px] text-[var(--cf-text-muted)]">
          {provider === "github"
            ? t("sidebar.needsGithubToken")
            : provider === "gitlab"
              ? t("sidebar.needsGitlabToken", { host: linkState.identifier })
              : provider === "bitbucket"
                ? t("sidebar.needsBitbucketToken", { workspace: linkState.identifier })
                : t("sidebar.needsTokenFor", { org: linkState.identifier })}{" "}
          <button onClick={() => openSettings("azure", provider)} className="text-[var(--cf-accent)] hover:underline">
            {t("statusbar.settings")}
          </button>
        </p>
      </CollapsibleSection>
    );
  }

  if (
    linkState.status === "notDetected" &&
    hosting.ado.length === 0 &&
    hosting.github.length === 0 &&
    hosting.gitlab.length === 0 &&
    hosting.bitbucket.length === 0
  ) {
    return (
      <CollapsibleSection {...fold} icon={GitPullRequest} title={t("sidebar.pullRequests")}>
        <div className="space-y-0.5">
          {PR_SECTIONS.map((section) => (
            <div
              key={section.key}
              className="flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[13px] text-[var(--cf-text-muted)]/60"
              title={t("sidebar.connectRequired")}
            >
              <Lock size={10} />
              <span>{t(section.labelKey)}</span>
            </div>
          ))}
        </div>
      </CollapsibleSection>
    );
  }

  if (linkState.status === "notDetected") {
    return (
      <CollapsibleSection {...fold} icon={GitPullRequest} title={t("sidebar.pullRequests")}>
        {hosting.github.length > 0 && (
          <button
            onClick={() => setShowConnect("github")}
            className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-[12px] text-[var(--cf-accent)] hover:bg-[var(--cf-hover)]"
          >
            <GitFork size={12} />
            {t("sidebar.linkGithubRepo")}
          </button>
        )}
        {hosting.gitlab.length > 0 && (
          <button
            onClick={() => setShowConnect("gitlab")}
            className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-[12px] text-[var(--cf-accent)] hover:bg-[var(--cf-hover)]"
          >
            <GitMerge size={12} />
            {t("sidebar.linkGitlabRepo")}
          </button>
        )}
        {hosting.bitbucket.length > 0 && (
          <button
            onClick={() => setShowConnect("bitbucket")}
            className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-[12px] text-[var(--cf-accent)] hover:bg-[var(--cf-hover)]"
          >
            <FolderGit2 size={12} />
            {t("sidebar.linkBitbucketRepo")}
          </button>
        )}
        {hosting.ado.length > 0 && (
          <button
            onClick={() => setShowConnect("azure")}
            className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-[12px] text-[var(--cf-accent)] hover:bg-[var(--cf-hover)]"
          >
            <Cloud size={12} />
            {t("sidebar.linkAdoRepo")}
          </button>
        )}
        {showConnect === "azure" && hosting.ado.length > 0 && (
          <ConnectAdoModal
            projectId={project.id}
            orgs={hosting.ado}
            onConnected={onConnected}
            onClose={() => setShowConnect(false)}
          />
        )}
        {showConnect === "github" && (
          <ConnectGithubModal
            projectId={project.id}
            hosts={hosting.github.map((c) => c.host)}
            onConnected={onConnected}
            onClose={() => setShowConnect(false)}
          />
        )}
        {showConnect === "gitlab" && (
          <ConnectGitlabModal
            projectId={project.id}
            hosts={hosting.gitlab.map((c) => c.host)}
            onConnected={onConnected}
            onClose={() => setShowConnect(false)}
          />
        )}
        {showConnect === "bitbucket" && (
          <ConnectBitbucketModal
            projectId={project.id}
            workspaces={hosting.bitbucket.map((c) => c.workspace)}
            onConnected={onConnected}
            onClose={() => setShowConnect(false)}
          />
        )}
      </CollapsibleSection>
    );
  }

  return (
    <CollapsibleSection
      icon={GitPullRequest}
      title={
        !fold.open && polled && polled.count > 0
          ? `${t("sidebar.pullRequests")} (${polled.count}${polled.more ? "+" : ""}${polled.fresh > 0 ? ` · ${t("sidebar.prsNew", { n: polled.fresh })}` : ""})`
          : t("sidebar.pullRequests")
      }
      // Unfolding it is what fetches the list — see `activated` — so the "open" group inside starts
      // unfolded in turn: asking for pull requests should land on the ones waiting on you, not on
      // another chevron. The other status groups stay folded, which is what keeps this from filling
      // the panel.
      {...fold}
      action={headerAction}
    >
      {loadError ? (
        <div className="space-y-1 px-1.5">
          <p className="text-[12px] text-[var(--cf-danger)]">{t("sidebar.prLoadError")}</p>
          <p className="text-[11px] text-[var(--cf-text-muted)]">{loadError}</p>
          <div className="flex items-center gap-3">
            <button
              onClick={() => void loadPullRequests(project.id)}
              className="text-[11px] text-[var(--cf-accent)] hover:underline"
            >
              {t("sidebar.retry")}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {PR_SECTIONS.map((section) => {
            // Which of the host's lists this group is fed from: open and draft pull requests come from
            // the open one, merged and closed from the other.
            const scopePages = section.key === "open" || section.key === "draft" ? openPages : closedPages;
            const scope = section.key === "open" || section.key === "draft" ? "open" : "closed";
            // `filter` already returns a fresh array, so sorting it in place cannot touch the store's.
            // `Date.parse`, not string comparison: the three hosts hand over different precisions of the
            // same ISO-8601 instant — whole seconds, milliseconds, variable fractional digits — and `.`
            // sorts before `Z`, so `…56.7Z` would order before `…56Z`. The id tiebreak is monotonic per
            // repository on all three.
            const items = prs
              .filter((pr) => pr.status === section.key)
              .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id);
            const shown = Math.min(shownByGroup[section.key] ?? PAGE, items.length);
            const Icon = PR_STATUS_ICON[section.key] ?? GitPullRequest;
            const open = openGroups[section.key] ?? section.defaultOpen ?? false;
            return (
              <div key={section.key}>
                {/* The chevron sits on the trailing edge rather than beside the label: these are
                    groups *within* an already-collapsible section, and a second column of chevrons
                    down the left would read as one nesting level deeper than it is. */}
                <button
                  onClick={() => toggleGroup(section.key, open)}
                  aria-expanded={open}
                  className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left text-[11px] font-medium text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
                >
                  <span className="min-w-0 flex-1 truncate">
                    {t(section.labelKey)} ({items.length}
                    {scopePages?.hasMore ? "+" : ""})
                  </span>
                  {open ? (
                    <ChevronDown size={11} className="shrink-0" />
                  ) : (
                    <ChevronRight size={11} className="shrink-0" />
                  )}
                </button>
                {/* Unmounted rather than hidden while folded — a repo with hundreds of closed PRs
                    would otherwise still build every row just to keep it off screen. */}
                {open && (
                  <div className="space-y-0.5">
                    {items.slice(0, shown).map((pr, at) => (
                      <button
                        key={pr.id}
                        onClick={() => openPr(pr)}
                        onContextMenu={(event) => {
                          // Its own entries first (open, copy the link, open on the host), then
                          // whatever active flows add («Menú contextual» triggers on a PR).
                          ensureFlowContextEntries();
                          const own: MenuItem[] = [
                            { label: t("sidebar.prOpen"), icon: Eye, onClick: () => openPr(pr) },
                            {
                              label: t("sidebar.prCopyLink"),
                              icon: Link2,
                              onClick: () =>
                                void navigator.clipboard
                                  .writeText(pr.url)
                                  .then(() => pushSuccessToast(t("sidebar.prLinkCopied")))
                                  .catch((e: unknown) => pushErrorToast(String(e))),
                            },
                            {
                              label: t(VIEW_ON_KEYS[pr.provider]),
                              icon: ArrowUpRight,
                              onClick: () => void openExternalUrl(pr.url).catch((e: unknown) => pushErrorToast(String(e))),
                            },
                          ];
                          const flowItems = flowMenuItems("pr", null, () => ({
                            id: pr.id,
                            title: pr.title,
                            status: pr.status,
                            sourceBranch: pr.source_branch,
                            targetBranch: pr.target_branch,
                            author: pr.author,
                            url: pr.url,
                            provider: pr.provider,
                            projectId: project.id,
                            repoPath: project.local_path,
                          }), false);
                          if (flowItems[0]) flowItems[0] = { ...flowItems[0], separated: true };
                          event.preventDefault();
                          setPrMenu({ x: event.clientX, y: event.clientY, items: [...own, ...flowItems] });
                        }}
                        style={pageDelay(at)}
                        className={`cf-rise flex w-full items-center gap-1.5 truncate rounded-md px-1.5 py-0.5 text-left text-[12px] ${
                          shownPrId === pr.id
                            ? "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]"
                            : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"
                        }`}
                      >
                        <Icon size={11} className="shrink-0" />
                        <span className="min-w-0 flex-1 truncate">{pr.title}</span>
                      </button>
                    ))}
                    {items.length === 0 &&
                      (scope === "open" ? !loading : scopePages !== undefined && !scopePages.loading && !scopePages.error) && (
                      <p className="px-1.5 text-[11px] text-[var(--cf-text-muted)]">{t("sidebar.noPRsInSection")}</p>
                    )}
                    <ShowMoreRow
                      hidden={items.length - shown}
                      onClick={() => revealMore(section.key, shown)}
                    />
                    {/* Past what is loaded, the host's next page — only once every loaded row of
                        this group is showing, so the two "more" rows never stand side by side. */}
                    {items.length - shown <= 0 && scopePages?.hasMore && (
                      <button
                        onClick={() => void loadMorePullRequests(project.id, scope)}
                        disabled={scopePages.loading}
                        title={scopePages.error ?? t("sidebar.loadMorePrsHint")}
                        className="flex w-full items-center justify-center gap-1.5 rounded-md px-2 py-1 text-center text-[11px] font-medium text-[var(--cf-accent)] hover:bg-[var(--cf-hover)] disabled:opacity-50"
                      >
                        {scopePages.loading && <RefreshCw size={10} className="animate-spin" />}
                        {t("sidebar.loadMorePrs")}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {showCreatePr && (
        <CreatePrModal
          project={project}
          onClose={() => setShowCreatePr(false)}
          onCreated={openPr}
        />
      )}
      {prMenu && <ContextMenu x={prMenu.x} y={prMenu.y} items={prMenu.items} onClose={() => setPrMenu(null)} />}
    </CollapsibleSection>
  );
}

function ProjectRow({
  project,
  at,
  reorder,
  canReorder = true,
}: {
  project: Project;
  at: number;
  reorder: HoldReorder;
  /** Off while the list is filtered: a position among the matches is not a position in the list. */
  canReorder?: boolean;
}) {
  const arrangement = useProjectArrangement(project);
  const activeProjectId = useWorkspaceStore((s) => s.activeProjectId);
  const setActiveProject = useWorkspaceStore((s) => s.setActiveProject);
  const removeProject = useWorkspaceStore((s) => s.removeProject);
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  // The folder this row points at is gone. Everything below reads off this: the row stops being
  // openable, draggable and unfoldable, and the strip of actions collapses to the one that still
  // means something — take it off the list. Opening it was never going to work; it pointed the git
  // engine at nothing and produced seven failures at once instead of naming the problem.
  const missing = useProjectMissing(project.local_path);
  // The other way a row can stop working, and the one with something to do about it: the folder is
  // right there, its `.git` is not. Everything the row takes away for `missing` it also takes away
  // here — opening it would point the git engine at a folder that is not a repository, which is the
  // pile of "could not find repository" failures this pair of verdicts exists to replace — but the
  // strip of actions keeps two entries instead of one, because the files are still on disk.
  const notARepo = useProjectNotARepo(project.local_path);
  // Showing in a window of its own. The row stays here and stays pressable — that is what
  // "detaching moves" looks like on a repository: pressing it brings that window forward instead of
  // opening the repo a second time. Two windows on one working copy would mean two editors over the
  // same files and two filesystem watchers on the same folder.
  const detachedTo = useDetachedLabel("repo", project.id);
  const returning = useWindowReturn("repo", project.id);
  const detachRepo = useWindowStore((s) => s.detach);
  const focusWindow = useWindowStore((s) => s.focus);
  const { initializing, init } = useInitRepo(project);
  /** Neither kind of broken row opens, drags or unfolds. Where the two differ is what is *offered*,
   *  which is the only thing below that reads `missing` and `notARepo` apart. */
  const broken = missing || notARepo;
  /** Where the right-click menu was opened, if it is open. */
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const openSettings = useUiStore((s) => s.openSettings);
  const t = useT();

  // Being the project in use *is* being unfolded: the branches, stashes and pull requests under a
  // row are the one unambiguous "this is the repo everything else on screen is about", and the tint
  // on the row alone was easy to lose track of with several projects listed. So there is no
  // expanded state to get out of step with the selection — and no fold control on the active row,
  // which could only ever have been used to hide the very thing that marks it.
  //
  // It replaces a `useState(isActive)` that read the selection once, on mount, and so opened
  // collapsed for the project restored at launch: `activeProjectId` arrives from the database after
  // the rows have already rendered, and nothing afterwards was telling the row to unfold.
  const isActive = project.id === activeProjectId;
  const [showCreateBranch, setShowCreateBranch] = useState(false);
  const [showMoveModal, setShowMoveModal] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [openingEditor, setOpeningEditor] = useState(false);
  // The editor this repository opens in, by name — its own choice, its workspace's or the app's.
  const editorLabel = useExternalEditorStore((s) => s.editorFor(project.id, project.workspace_id)?.label ?? "VS Code");
  const [removing, setRemoving] = useState(false);

  // The rows' spring, the selection pill's, at the motion level in force — see `useSlide`.
  const slide = useSlide();

  const select = () => {
    if (detachedTo) {
      void focusWindow(detachedTo);
      return;
    }
    setActiveProject(project.id);
  };

  /** Sends the repository out to a window of its own — the frontend-and-backend-at-once case. */
  const sendOut = async () => {
    const moved = await detachRepo("repo", project.id, project.name);
    // Only once the window exists. Refused, the repository stays selected here rather than leaving
    // the main window on a repo it has just stopped being able to show.
    if (moved && activeProjectId === project.id) setActiveProject("");
  };

  /** Takes the repository off the list. Nothing on disk is touched — there is nothing left to
   *  touch, which is the whole reason this row is offering it. */
  const removeMissing = async () => {
    if (!(await confirmAction(t("settings.removeProjectConfirm", { name: project.name })))) return;
    setRemoving(true);
    try {
      await removeProject(project.id, project.workspace_id);
      // No `setRemoving(false)` on success: the row it belongs to is gone with the project.
    } catch (err) {
      pushErrorToast(String(err));
      setRemoving(false);
    }
  };

  const otherWorkspaces = workspaces.filter((w) => w.id !== project.workspace_id);

  const drag = reorder.drag;
  const held = drag?.key === project.id;
  /** Which of this row's edges the held repository would land against, if either. Drawn on the
   *  neighbouring row rather than inserted between the rows, so showing where the drop goes doesn't
   *  push the list around while it is being aimed at. */
  const dropEdge =
    drag && drag.to === at && drag.from !== at ? (drag.from < drag.to ? "bottom" : "top") : null;

  /**
   * How the row is tinted, and whether it answers the pointer at all.
   *
   * A repository that cannot be opened — its folder gone, or its folder no longer a repository —
   * gets neither the selection colours nor a hover: there is nothing to select and nothing to hover
   * *for*. It keeps the muted text so it stays readable as a list entry, and everything that said
   * "this is a thing you open" comes off.
   */
  const rowTone = broken
    ? "cursor-default text-[var(--cf-text-muted)]"
    : `${held ? "cursor-grabbing opacity-40" : "cursor-pointer"} ${
        isActive
          ? "text-[var(--cf-text)]"
          : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"
      }`;

  return (
    // The row and its tree move as one block when a tree above them opens or closes: a transform from
    // where the block was to where it lands (`layout="position"`), never a height — see the tree's
    // note below. `relative` holds the tree this row is leaving while it closes.
    <motion.div layout="position" transition={slide} className="relative">
      {/* The click target is the whole row, not just its label. The row is a strip of controls, so
          selecting the project lives on the container rather than on the name alone — which left
          the padding around the text, and the gaps between the chips, hovering as if clickable and
          doing nothing. Every control inside stops propagation, so each still means only itself. */}
      <div
        data-reorder={project.id}
        // A repository that is not on disk is not something to pick up and rearrange either. The
        // hold comes off with the click, so the row has exactly one gesture left on it — the bin.
        onPointerDown={broken || !canReorder ? undefined : (e) => reorder.beginHold(e, at, project.id)}
        onClick={() => {
          if (broken || reorder.swallowsClick()) return;
          select();
        }}
        // Right-click. The row already carries the actions it has room for — open in a window,
        // remove — behind a hover strip; this is where the rest live. The sidebar had no menu at
        // all, and because the app swallows the webview's own (see `contextMenuGuard`), a
        // right-click on a repository did nothing whatsoever.
        onContextMenu={(event) => {
          event.preventDefault();
          setMenu({ x: event.clientX, y: event.clientY });
        }}
        // The one place the *reason* fits. The row itself can only afford the strike-through; the
        // path is what turns "this is broken" into "I moved that folder last week", and for the
        // other verdict what turns it into "I deleted that .git on purpose last night".
        title={
          missing
            ? t("sidebar.projectMissing", { path: project.local_path })
            : notARepo
              ? t("sidebar.projectNotARepo", { path: project.local_path })
              : detachedTo
                ? t("windows.focusWindow")
                : undefined
        }
        style={riseDelay(at)}
        className={`cf-rise group relative flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-sm transition-colors ${rowTone}`}
      >
        {/* The fill *slides* from the project you left to the one you picked, instead of blinking
            off one row and on at another — the same shared pill the Settings nav uses, and the same
            spring, so the two selections in the app move at one speed. The rows stay mounted while
            it travels, which is the condition the tween needs (see `ActivePill`).

            Not drawn on a missing repository even while it is still the active one: the folder
            disappearing under an open project is exactly the case where "this is the repo
            everything else on screen is about" has stopped being true. */}
        {isActive && !broken && !detachedTo && <ActivePill layoutId="cf-project-pill" radius="rounded-lg" variant="raised" />}
        {/* And the folded rail's marker, on the panel's own left edge (`-left-3` undoes the list's
            `px-3`): the raised fill alone is a faint step on the dark frame. Its own `layoutId`,
            so folding the panel does not send it flying to the rail. */}
        {isActive && !broken && !detachedTo && !held && (
          <ActiveMarker layoutId="cf-repo-marker-list" color={monogramMarkColor(project.color)} className="-left-3 inset-y-1.5" />
        )}
        {/* After the pill, so the hold reads on the open repository too — which is the one most
            likely to be dragged, and the one whose selection fill would otherwise cover it. */}
        {!broken && reorder.arming === project.id && <HoldProgress shape="bar" />}
        {dropEdge && (
          <span
            aria-hidden
            className={`pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-[var(--cf-accent-fill)] ${
              dropEdge === "top" ? "-top-px" : "-bottom-px"
            }`}
          />
        )}
        {broken ? (
          // In place of the reveal button, not beside it: for a folder that is gone there is
          // nothing to reveal, and a control that opens a file manager on nothing is worse than no
          // control — while for one that is merely not a repository, revealing it is the least
          // useful of the three things the row now offers. It also drops the project's colour,
          // which is the most saturated thing in the row: a repository that cannot be opened should
          // not be the first thing the eye lands on in the list. The two glyphs differ because the
          // two states do — an absent folder, and a folder with no git in it.
          <span
            aria-hidden
            className="relative flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[var(--cf-text-muted)]"
          >
            {missing ? <FolderX size={13} /> : <Unlink size={13} />}
          </span>
        ) : (
          <button
            title={t("sidebar.revealInFileManager")}
            // A press on a control that does its own thing is not a press on the row: without this,
            // resting on the folder chip long enough picks the repository up instead.
            onPointerDown={(e) => e.stopPropagation()}
            onClick={async (e) => {
              e.stopPropagation();
              setRevealing(true);
              try {
                await revealInFileManager(project.local_path);
              } finally {
                setRevealing(false);
              }
            }}
            // `cf-chip-button` rings the square on hover (see index.css) — without it the chip was
            // the one control in the row that gave no sign of being one.
            //
            // Dimmed while this isn't the open project, the same as the folded rail does it. The row
            // already says which one is open twice — a tinted background and a brighter label — but
            // the chip is the most saturated thing in the whole column, and four of them at full
            // strength drowned both. On hover it comes back, so pointing at a row still shows its
            // colour as it really is.
            className={`cf-chip-button relative flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[6px] text-[10.5px] font-bold tracking-[0.02em] transition-opacity ${
              isActive || detachedTo ? "" : "opacity-75 group-hover:opacity-100"
            }`}
            style={monogramStyle(project.color)}
          >
            {revealing ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <span key={returning?.id ?? "rest"} className={returning ? "cf-return-land" : undefined}>
                {monogram(project.name)}
              </span>
            )}
            {returning && (
              <ReturnBurst
                side="right"
                besideOf='[data-tour="projects-panel"]'
                tone={project.color}
                label={t("windows.returned", { name: project.name })}
                leading={<RepoMark project={project} />}
              />
            )}
            {/* The one mark that says this repository is not in this window. On the chip rather
                than beside the name, because the chip is the row's anchor and the name is the part
                that has to stay readable. */}
            {detachedTo && (
              <span
                aria-hidden
                className="pointer-events-none absolute -right-1 -top-1 flex h-3 w-3 items-center justify-center rounded-[3px] border border-[var(--cf-accent)] bg-[var(--cf-surface)] text-[var(--cf-accent)]"
              >
                <ArrowUpRight size={8} />
              </span>
            )}
          </button>
        )}
        {broken ? (
          // A span, not a button: a disabled button is still a tab stop's worth of furniture
          // promising something, and the strike-through is the whole message. Screen readers get
          // the same sentence the pointer gets, since the row's `title` is not announced.
          //
          // Struck through only for a folder that is gone. A repository whose `.git` was deleted
          // still *is* the folder the name says it is — the files are all there — so striking out
          // its name would be claiming something that isn't true. Muted, unopenable and carrying
          // its own two buttons is the whole of what is wrong with it.
          <span className="relative flex min-w-0 flex-1 items-center gap-2 self-stretch">
            <span
              className={`min-w-0 flex-1 truncate font-medium ${
                missing ? "line-through decoration-[1.5px]" : ""
              }`}
            >
              {project.name}
            </span>
            <span className="sr-only">
              {missing
                ? t("sidebar.projectMissing", { path: project.local_path })
                : t("sidebar.projectNotARepo", { path: project.local_path })}
            </span>
          </span>
        ) : (
          <>
            {/* Kept as a button so the row is still reachable and activatable from the keyboard — the
                container's handler covers the pointer, this covers focus. `stopPropagation` so a click
                landing on the name selects once rather than twice. */}
            {/* No `onPointerDown` guard here, unlike the chips either side of it: the name is most of
                the row's width and the natural place to grab it, so the hold has to reach through. The
                click it swallows afterwards is this button's own — it stops propagation, so the row's
                handler never runs and exactly one of the two consumes the flag. */}
            <button
              onClick={(e) => {
                e.stopPropagation();
                if (reorder.swallowsClick()) return;
                select();
              }}
              // The name shown is a label, not the folder's: double-click renames it in place.
              onDoubleClick={(e) => {
                e.stopPropagation();
                void arrangement.extras.onRename?.();
              }}
              className="relative flex min-w-0 flex-1 items-center gap-2 self-stretch text-left"
            >
              <span className="min-w-0 flex-1 truncate font-medium">{project.name}</span>
            </button>
            <TicketChip project={project} isActive={isActive} />
            <ProjectBadges project={project} isActive={isActive} />
          </>
        )}
        {broken ? (
          // What is left of the strip, and none of it hover-revealed: a row that has lost
          // everything else it could do must not also hide the things it can.
          //
          // The repair comes first and only exists for the second verdict — there is nothing to
          // initialise in a folder that is not there. Its hover is the accent rather than the
          // danger colour, because between these two buttons one keeps the project and one drops
          // it, and that difference should be readable before the click rather than in the dialog.
          <>
            {notARepo && (
              <button
                title={t("sidebar.initProject")}
                aria-label={`${project.name} — ${t("common.initRepo")}`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  void init();
                }}
                disabled={initializing}
                className="relative flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md text-[var(--cf-text-muted)] transition-colors hover:bg-[var(--cf-hover)] hover:text-[var(--cf-accent)] disabled:opacity-40"
              >
                {initializing ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <GitBranchPlus size={13} />
                )}
              </button>
            )}
            <button
              title={t("sidebar.removeMissingProject")}
              aria-label={t("sidebar.removeMissingProject")}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                void removeMissing();
              }}
              disabled={removing}
              className="relative flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md text-[var(--cf-text-muted)] transition-colors hover:bg-[var(--cf-hover)] hover:text-[var(--cf-danger)] disabled:opacity-40"
            >
              {removing ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
            </button>
          </>
        ) : (
          <>
            {/* Both row actions wear the same square as the "clone" and "add repository" chips above
                the list — 22px, rounded, with a hover fill — so a control that only appears on
                row hover still says it is one once it's there. They were bare icons, which lit up
                nothing at all under the pointer. */}
            {/* First in the strip, because it is the one action here that changes where the
                repository *is* rather than what is done to it. Absent once it is out: the row
                itself is already the way back to that window. */}
            {!detachedTo && (
              <button
                title={t("windows.openInWindow")}
                aria-label={`${project.name} — ${t("windows.openInWindow")}`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  void sendOut();
                }}
                className={ROW_ACTION_CLASS}
              >
                <ArrowUpRight size={13} />
              </button>
            )}
            <button
              title={t("sidebar.openInEditor", { editor: editorLabel })}
              aria-label={t("sidebar.openInEditor", { editor: editorLabel })}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={async (e) => {
                e.stopPropagation();
                setOpeningEditor(true);
                try {
                  await useExternalEditorStore.getState().open(project.local_path, { projectId: project.id, workspaceId: project.workspace_id });
                } finally {
                  setOpeningEditor(false);
                }
              }}
              className={ROW_ACTION_CLASS}
            >
              {openingEditor ? <Loader2 size={13} className="animate-spin" /> : <Code2 size={13} />}
            </button>
            {otherWorkspaces.length > 0 && (
              <button
                title={t("sidebar.moveToWorkspace")}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setShowMoveModal(true);
                }}
                className={ROW_ACTION_CLASS}
              >
                <FolderInput size={13} />
              </button>
            )}
          </>
        )}
      </div>

      {(showMoveModal || arrangement.moveOpen) && (
        <MoveProjectModal
          project={project}
          onClose={() => {
            setShowMoveModal(false);
            arrangement.closeMove();
          }}
        />
      )}

      {/* The whole branch/stash/PR tree unfolds under the row you picked while the one under the row
          you left folds away, both at once — one movement rather than two panels swapping. Nothing
          is laid out per frame: the tree takes its full height at once and is uncovered from the
          top by a clip, while the rows below slide down with transforms (`layout` above) on the
          same curve, so each row's top rides the clip's edge and never crosses the tree. Leaving,
          the tree is taken out of the flow at once (`popLayout`) and clipped away upwards while the
          rows below slide up the same way. Faded in the flow instead, it held its full height,
          empty, until the fade ended and the list jumped (user report, 2026-10-01: "el anterior
          queda con un vacío"); tweening heights instead moved the rows under the sliding selection
          pill every frame, which threw it off its target. `initial={false}` keeps the app's first
          paint from playing it: on launch there is no previous project to have come from. */}
      <AnimatePresence initial={false} mode="popLayout">
        {/* `!broken` for the same reason the pill above comes off: branches, stashes and pull
            requests read from `repoStore`, which is still pointed at the folder that vanished — or
            at the folder whose `.git` did — so what would unfold under one of these rows is the
            last thing it managed to read before that happened. It folds away rather than
            disappearing, because the exit animation is the one thing here that still works. */}
        {isActive && !broken && !detachedTo && (
          <motion.div
            key="project-tree"
            initial={{ clipPath: TREE_HIDDEN, opacity: 0 }}
            // No clip left behind once open: an inset of 0 still clips, and a focus ring at the
            // tree's edge would be cut.
            animate={{ clipPath: TREE_SHOWN, opacity: 1, transitionEnd: { clipPath: "none" } }}
            exit={{ clipPath: [TREE_SHOWN, TREE_HIDDEN], opacity: 0 }}
            // The rows' own spring (and the selection pill's): the clip's edge and the top of the row
            // under it have to be at the same place on every frame.
            transition={slide}
          >
            <ProjectTree project={project} onNewBranch={() => setShowCreateBranch(true)} />
          </motion.div>
        )}
      </AnimatePresence>

      {showCreateBranch && <RowCreateBranchModal onClose={() => setShowCreateBranch(false)} />}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          heading={project.name}
          items={projectMenuItems({
            project,
            broken,
            detached: detachedTo !== null,
            t,
            onOpen: select,
            onDetach: () => void sendOut(),
            onFocusWindow: () => detachedTo && void focusWindow(detachedTo),
            onReveal: () =>
              void revealInFileManager(project.local_path).catch((e: unknown) => pushErrorToast(String(e))),
            onCopyPath: () => {
              void navigator.clipboard
                .writeText(project.local_path)
                .then(() => pushSuccessToast(t("common.copied")))
                .catch((e: unknown) => pushErrorToast(String(e)));
            },
            onNewBranch: isActive ? () => setShowCreateBranch(true) : undefined,
            onSettings: () => openSettings("projects"),
            onRemove: () => void removeMissing(),
            onOpenTerminal: () => openTerminalIn(project.id, project.local_path),
            ...arrangement.extras,
          })}
          onClose={() => setMenu(null)}
        />
      )}
    </motion.div>
  );
}

/**
 * What unfolds under the open repository: its branches, remotes, tags, stashes and pull requests.
 *
 * Its own component, mounted only under the active row, because it is the part that reads `repoStore`
 * — the branches, the status, which checkout is in flight, whether the repository is still loading.
 * Those subscriptions used to sit in `ProjectRow` itself, so every row in the list, open or not,
 * re-rendered on each of the eight or so writes a repository switch makes to that store, and every
 * one of them sat in a `layout` motion.div that measured itself again each time. Only the open row
 * shows any of it; now only the open row (and the one folding away) listens.
 */
function ProjectTree({ project, onNewBranch }: { project: Project; onNewBranch: () => void }) {
  const localBranchesFold = useSectionFold("localBranches");
  const branches = useRepoStore((s) => s.branches);
  const status = useRepoStore((s) => s.status);
  const checkoutBranch = useRepoStore((s) => s.checkoutBranch);
  const checkoutDetached = useRepoStore((s) => s.checkoutDetached);
  const deleteBranch = useRepoStore((s) => s.deleteBranch);
  const setBranchLocked = useRepoStore((s) => s.setBranchLocked);
  const mergeBranch = useRepoStore((s) => s.mergeBranch);
  const checkingOutBranch = useRepoStore((s) => s.checkingOutBranch);
  const projectLoading = useRepoStore((s) => s.projectLoading);
  const setActiveView = useUiStore((s) => s.setActiveView);
  const t = useT();
  // A merge lands on the *current* branch, so it's that branch's lock that stops one — not the
  // lock of whichever row the merge button happens to sit on.
  const currentBranch = branches.find((b) => b.is_head) ?? null;
  const mergeBlockedBy = currentBranch?.is_locked ? currentBranch.name : null;
  // Keyed on the repository and not on `branches`: the array is replaced on every filesystem-watcher
  // tick. See `useIncremental`.
  const repoPath = useRepoStore((s) => s.repoPath);
  const localBranches = branches.filter((b) => !b.is_remote);
  const localWindow = useIncremental(localBranches.length, repoPath);

  return (
    <>
      {projectLoading && <TreeSkeleton />}

      {!projectLoading && (
        <div className="ml-6 mt-1 space-y-3 border-l border-[var(--cf-border)] pl-3">
          <CollapsibleSection
            {...localBranchesFold}
            icon={GitBranch}
            title={`${t("sidebar.localBranches")} (${localBranches.length})`}
            action={({ expand }) => (
              <button
                // The form is a modal now, so "+" always means the same thing. The section is
                // still unfolded, so the branch that gets created is visible when it lands.
                onClick={() => {
                  expand();
                  onNewBranch();
                }}
                className="flex h-[22px] w-[22px] items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
                title={t("sidebar.newBranch")}
              >
                <Plus size={14} />
              </button>
            )}
          >
            <div className="space-y-0.5">
              {/* Detaching leaves every row unhighlighted, which on its own is indistinguishable
                  from "the checkout did nothing". This row is what says otherwise. */}
              {status?.is_detached && (
                <div className="mb-1 flex items-center gap-1.5 rounded-md border border-dashed border-[var(--cf-border)] px-1.5 py-1 text-[12px] text-[var(--cf-warning)]">
                  <Unlink size={11} className="shrink-0" />
                  <span className="min-w-0 flex-1 truncate" title={t("sidebar.detachedHint")}>
                    {t("sidebar.detachedAt", { sha: status.head_oid?.slice(0, 7) ?? "?" })}
                  </span>
                </div>
              )}
              {localBranches.slice(0, localWindow.shown).map((b, at) => {
                  const isCheckingOut = checkingOutBranch === b.name;
                  // A branch with no commit behind it: the one HEAD points at in a repository whose
                  // first commit hasn't happened. It is listed because the status bar names it and a
                  // branch list without it reads as wrong — but there is nothing to check out, and
                  // nothing to detach at, so the two controls that would try are taken away rather
                  // than left to fail. Merge and delete are already gone with `is_head`.
                  const unborn = b.target === null;
                  return (
                    <div key={b.name} style={pageDelay(at)} className="cf-rise group flex items-center">
                      <button
                        onClick={() => checkoutBranch(b.name)}
                        disabled={checkingOutBranch !== null || unborn}
                        title={unborn ? t("branch.unbornHint") : undefined}
                        // `disabled:cursor-wait` is about the checkout in flight, so an unborn row —
                        // disabled for a reason that will never resolve by waiting — takes the
                        // default cursor back.
                        className={`flex flex-1 min-w-0 items-center gap-1.5 truncate rounded-md px-1.5 py-0.5 text-left text-[13px] ${
                          unborn ? "disabled:cursor-default" : "disabled:cursor-wait"
                        } ${
                          b.is_head
                            ? "font-semibold text-[var(--cf-accent)]"
                            : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"
                        }`}
                      >
                        {isCheckingOut ? (
                          <Loader2 size={10} className="shrink-0 animate-spin" />
                        ) : (
                          <CircleDot size={10} className={`shrink-0 ${b.is_head ? "opacity-100" : "opacity-30"}`} />
                        )}
                        <span className="flex-1 min-w-0 truncate">{b.name}</span>
                        {(b.ahead > 0 || b.behind > 0) && (
                          <span className="shrink-0 text-[10.5px] text-[var(--cf-text-muted)]">
                            {b.ahead > 0 && `↑${b.ahead}`}
                            {b.behind > 0 && `↓${b.behind}`}
                          </span>
                        )}
                      </button>
                      {/* One padlock, drawn as the state it is in — shut when locked, open when
                          not — and clicking it flips that state. A separate always-on badge next
                          to it meant a shut padlock and an open one sat side by side, which read
                          as a contradiction rather than as "locked, click to unlock".
                          A lock that came from the app-wide rule list says so in its tooltip:
                          the click still unlocks this one branch, and a padlock that appeared on
                          its own is worth explaining where it came from. */}
                      {/* The padlock goes with the rest on an unborn branch, and for the same
                          reason rather than for tidiness: `set_branch_locked` resolves the ref
                          before writing, so there is nothing here for it to find. A lock would
                          also be guarding nothing — what it holds back is merging and pushing,
                          neither of which a branch with no commits can do. It comes back with the
                          first commit, along with the ref. */}
                      {!unborn && (
                        <button
                          title={
                            b.locked_by_rule
                              ? t("branch.lockedByRuleToggle")
                              : b.is_locked
                                ? t("branch.lockedToggle")
                                : t("branch.lock")
                          }
                          onClick={() => setBranchLocked(b.name, !b.is_locked)}
                          className={`ml-1 shrink-0 hover:text-[var(--cf-warning)] ${
                            b.is_locked
                              ? "block text-[var(--cf-warning)]"
                              : "hidden text-[var(--cf-text-muted)] group-hover:block"
                          }`}
                        >
                          {b.is_locked ? <Lock size={12} /> : <LockOpen size={12} />}
                        </button>
                      )}
                      {!unborn && (
                        <button
                          title={t("sidebar.checkoutDetached")}
                          disabled={checkingOutBranch !== null}
                          onClick={() => checkoutDetached(b.name)}
                          className="ml-1 hidden shrink-0 text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)] group-hover:block"
                        >
                          <Unlink size={12} />
                        </button>
                      )}
                      {!b.is_head && (
                        <button
                          title={
                            mergeBlockedBy
                              ? t("branch.lockedCannotMerge", { name: mergeBlockedBy })
                              : t("sidebar.mergeIntoCurrent")
                          }
                          disabled={checkingOutBranch !== null || mergeBlockedBy !== null}
                          onClick={async () => {
                            const outcome = await mergeBranch(b.name);
                            if (outcome?.status === "conflicts") setActiveView("changes");
                          }}
                          className="ml-1 hidden shrink-0 text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:text-[var(--cf-text-muted)] group-hover:block"
                        >
                          <GitMerge size={12} />
                        </button>
                      )}
                      {!b.is_head && (
                        <button
                          title={t("sidebar.deleteBranch")}
                          // Confirmed in the store, like the merge and stash actions, so the
                          // diagram is the same one everywhere and no caller can skip it.
                          onClick={() => deleteBranch(b.name, false)}
                          className="ml-1 hidden shrink-0 text-[var(--cf-text-muted)] hover:text-[var(--cf-danger)] group-hover:block"
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                  );
                })}
              <ShowMoreRow hidden={localWindow.hidden} onClick={localWindow.more} />
              {localBranches.length === 0 && (
                <p className="px-1.5 text-[12px] text-[var(--cf-text-muted)]">{t("sidebar.noBranches")}</p>
              )}
            </div>
          </CollapsibleSection>

          <RemoteBranchesSection branches={branches} />

          <RemoteUrlSection />

          <TagsSection />

          <StashesSection />

          <SubmodulesSection />

          <WorktreesSection />

          <PullRequestsSection project={project} />
        </div>
      )}
    </>
  );
}

/** The new-branch form opened from a row. Reads the branches itself, so the row that opens it does
 *  not have to listen to `repoStore` all the time just to hand them over — see `ProjectTree`. */
function RowCreateBranchModal({ onClose }: { onClose: () => void }) {
  const branches = useRepoStore((s) => s.branches);
  return <CreateBranchModal branches={branches} onClose={onClose} />;
}

/**
 * The repository tree while its first read is on its way: the closed sections it is about to be,
 * drawn as bars at their own heights and spacing — four headings with a "+" (22px), the pull
 * requests' without one, `space-y-3` between them. Five generic rows were 40px shorter than the
 * sections that replaced them, so the rows under the tree that had just unfolded jumped down when
 * the repository arrived.
 */
const TREE_SKELETON: { height: string; width: string }[] = [
  { height: "h-[22px]", width: "62%" },
  { height: "h-[22px]", width: "46%" },
  { height: "h-[22px]", width: "40%" },
  { height: "h-[22px]", width: "44%" },
  { height: "h-[16.5px]", width: "52%" },
];

function TreeSkeleton() {
  return (
    <div aria-hidden className="ml-6 mt-1 space-y-3 border-l border-[var(--cf-border)] pl-3">
      {TREE_SKELETON.map(({ height, width }, at) => (
        <div key={at} className={`flex items-center ${height}`}>
          <Skeleton className="h-3 rounded" style={{ width }} />
        </div>
      ))}
    </div>
  );
}

/** A path's last segment — what a repository is called, on either platform's separator. Falls back
 * to the whole path for a root, which has no last segment to take. */
function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * The terminal, the services and settings, at the foot of this panel — moved here from the status
 * bar and made bigger at the user's ask (2026-09-25), which left that bar to the repository it
 * reports on. The panels above, the gear at the very bottom: the user's order.
 *
 * Terminal and Servicios were one button, "Servicios y terminales", over one combined panel; the
 * user split them (2026-09-30), so each has its own button and its own panel in the dock. Pressing
 * the other one switches the dock over rather than closing it; pressing the lit one closes it (see
 * `terminalStore.toggleDock`).
 *
 * Controls about the whole app rather than about a repository, in the corner the app rail across
 * the window keeps for its own one: the same 32px square as the tour's cap there, the same short rule
 * above, lit in the accent while their panel is open.
 *
 * **Folded they are icons; unfolded they are rows with their names**, the way the projects above
 * them are chips folded and named rows unfolded. A column of bare icons hard against the left of a
 * 300px panel read as something that had failed to lay out ("expandido se ve horrible"). Either way
 * the icon sits in the same 32px box on the rail's axis — folded the rail is 56px and centres it on
 * 28, unfolded `px-3` starts the row at 12 — so folding never moves the glyphs, and the status bar
 * starts on that same axis (see `StatusBar`). The `data-tour` anchors travel with them; the tour's
 * terminal step points at `toggle-terminal` and `toggle-services`.
 */
function SidebarFoot({ collapsed }: { collapsed: boolean }) {
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const toggleSettings = useUiStore((s) => s.toggleSettings);
  const dockOpen = useTerminalStore((s) => s.panelOpen);
  const dockView = useTerminalStore((s) => s.dockView);
  const toggleDock = useTerminalStore((s) => s.toggleDock);
  const t = useT();
  const hint = useShortcutHint();
  // Whether anything is running — in any workspace, as the status bar counts it. The bar says how
  // many; this only says that there is something, on the button that shows them.
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const runtime = useServicesStore((s) => s.runtime);
  const servicesRunning = deriveRunning(runtime, workspaceId).length > 0;
  useEffect(() => ensureServicesSync(), []);

  const dockItems = [
    {
      tour: "toggle-terminal",
      open: dockOpen && dockView === "terminal",
      onClick: () => toggleDock("terminal"),
      icon: <TerminalSquare size={17} />,
      label: t("tabbar.terminal"),
      tip: hint("panel.terminal", t("terminal.toggle")),
    },
    {
      tour: "toggle-services",
      open: dockOpen && dockView === "services",
      onClick: () => toggleDock("services"),
      // The glyph the running-services badge in the status bar wears, so the two read as one thing.
      icon: <CirclePlay size={17} />,
      label: t("services.title"),
      tip: hint("shell.services", t("services.toggle")),
      running: servicesRunning,
    },
  ];
  const settingsItem: FootItem = {
    tour: "open-settings",
    open: settingsOpen,
    onClick: toggleSettings,
    icon: <Settings size={17} />,
    label: t("statusbar.settings"),
    tip: hint("app.settings", t("statusbar.settings")),
  };

  /**
   * The three dock buttons share one box that slides between them (user, 2026-11-12: «quiero ver
   * una animación de desplazamiento pero que se vea fluida»), instead of each lighting its own.
   * Only one dock panel is open at a time, so there is only ever one box to move; settings opens a
   * window, not the dock, and can be lit together with one of them, so it keeps a box of its own.
   *
   * One element moved by `transform` on a CSS transition — not a framer `layoutId` pill
   * (`ActivePill`): that one measures both rects on every change, and here the geometry is fixed —
   * 32px rows 2px apart — so the place is plain arithmetic, the move is compositor-only, and nothing
   * but this foot re-renders. `data-motion="off"` zeroes the transition like every other.
   *
   * Closing the lit one fades the box where it stands rather than sending it anywhere; opening one
   * from nothing jumps the (invisible) box to it and fades in there — sliding in from wherever the
   * last panel was would be a move from a place nothing is.
   */
  const openAt = dockItems.findIndex((item) => item.open);
  const lastAt = useRef(Math.max(openAt, 0));
  const wasOpenAt = useRef(openAt);
  const fromNothing = wasOpenAt.current === -1 && openAt !== -1;
  if (openAt !== -1) lastAt.current = openAt;
  useEffect(() => {
    wasOpenAt.current = openAt;
  }, [openAt]);

  return (
    <>
      <div
        className={
          collapsed ? "mx-auto h-px w-5 shrink-0 bg-[var(--cf-border)]" : "mx-3 h-px shrink-0 bg-[var(--cf-border)]"
        }
      />
      <div className={`flex shrink-0 flex-col gap-0.5 pb-2 pt-2 ${collapsed ? "items-center" : "px-3"}`}>
        <div className={`relative flex flex-col gap-0.5 ${collapsed ? "items-center" : ""}`}>
          <span
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 h-8 rounded-lg border border-[color-mix(in_oklab,var(--cf-accent)_45%,transparent)] bg-[var(--cf-accent-soft)]"
            style={{
              // `h-8` plus `gap-0.5` per row above it.
              transform: `translateY(${lastAt.current * 2.125}rem)`,
              opacity: openAt === -1 ? 0 : 1,
              transition: fromNothing
                ? "opacity 160ms ease-out"
                : `transform 240ms ${EASE_OUT}, opacity 160ms ease-out`,
            }}
          />
          {dockItems.map((item) => (
            <FootButton key={item.tour} item={item} collapsed={collapsed} boxed={false} />
          ))}
        </div>
        <FootButton item={settingsItem} collapsed={collapsed} boxed />
      </div>
    </>
  );
}

interface FootItem {
  tour: string;
  open: boolean;
  onClick: () => void;
  icon: ReactNode;
  label: string;
  tip: ReactNode;
  running?: boolean;
}

/**
 * One of the foot's buttons. `boxed`: it draws its own open box; the dock's three leave theirs to
 * the sliding one behind them and only take its colour. `relative` either way, so a button paints
 * above that box rather than under it.
 */
function FootButton({ item, collapsed, boxed }: { item: FootItem; collapsed: boolean; boxed: boolean }) {
  return (
    <Tooltip side="right" label={item.tip}>
      <button
        onClick={item.onClick}
        data-tour={item.tour}
        aria-label={item.label}
        aria-pressed={item.open}
        // Open is a box, not only a colour (user, 2026-11-03): the accent's soft fill and a ring,
        // the same in the folded rail.
        className={`relative flex h-8 shrink-0 items-center rounded-lg border transition-colors duration-100 ${
          collapsed ? "w-8 justify-center" : "w-full pr-2"
        } ${
          item.open
            ? boxed
              ? "border-[color-mix(in_oklab,var(--cf-accent)_45%,transparent)] bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]"
              : "border-transparent text-[var(--cf-accent)]"
            : `border-transparent text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] ${collapsed ? "hover:text-[var(--cf-accent)]" : "hover:text-[var(--cf-text)]"}`
        }`}
      >
        {collapsed ? (
          <FootIcon icon={item.icon} running={item.running} />
        ) : (
          <>
            <span className="flex h-8 w-8 shrink-0 items-center justify-center">
              <FootIcon icon={item.icon} running={item.running} />
            </span>
            <span className="min-w-0 truncate text-[13px] font-medium">{item.label}</span>
          </>
        )}
      </button>
    </Tooltip>
  );
}

/** A foot button's glyph, with the green dot that says something it shows is running. */
function FootIcon({ icon, running }: { icon: ReactNode; running?: boolean }) {
  return (
    <span className="relative flex">
      {icon}
      {running && (
        <span aria-hidden className="absolute -right-0.5 -top-0.5 h-[7px] w-[7px] rounded-full bg-[var(--cf-success)]" />
      )}
    </span>
  );
}

export function Sidebar() {
  // The flows that add right-click entries, read as the window opens: a menu is built the instant
  // it opens, and one started the reading itself showed nothing the first time.
  useEffect(() => ensureFlowContextEntries(), []);
  // Which editors this machine has and which each repository opens in, for «Abrir en …».
  useEffect(() => {
    void useExternalEditorStore.getState().load();
  }, []);
  const collapsed = useProjectsFolded();
  // In a window with no room for it beside the work, it opens over it (`shellFitStore`).
  const over = useShellFitStore((s) => s.foldProjects && s.projectsOver);
  const widest = useShellFitStore((s) => s.projectsMax);
  const lifted = useShellFitStore((s) => s.foldProjects);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const projectsByWorkspace = useWorkspaceStore((s) => s.projectsByWorkspace);
  const loadWorkspaces = useWorkspaceStore((s) => s.loadWorkspaces);
  const addProject = useWorkspaceStore((s) => s.addProject);
  const reorderProject = useWorkspaceStore((s) => s.reorderProject);
  // Never under the floor, for a width saved before the floor was raised.
  const sidebarWidth = Math.max(SIDEBAR_MIN, Math.min(useLayoutStore((s) => s.sizes.sidebarWidth), widest));
  /** The width when the current drag began: what the panel comes back at if that drag folds it. */
  const sidebarDragFrom = useRef(sidebarWidth);
  const setSize = useLayoutStore((s) => s.setSize);
  const commitSize = useLayoutStore((s) => s.commitSize);
  const openProjectInit = useUiStore((s) => s.openProjectInit);
  // In the store rather than in local state so the command palette can open the same modal — the
  // sidebar still owns it and renders it below.
  const cloneModalOpen = useUiStore((s) => s.cloneModalOpen);
  const openCloneModal = useUiStore((s) => s.openCloneModal);
  const closeCloneModal = useUiStore((s) => s.closeCloneModal);
  const t = useT();
  /** The repositories a pick turned up, waiting for the user to choose which to import. */
  const [folderScan, setFolderScan] = useState<{
    folders: string[];
    repos: FoundRepo[];
    truncated: boolean;
    /** Which of `repos` this workspace already holds, keyed by the found repository's path. Not a
     *  list of paths: the copy already here is usually at a *different* path, which is the thing
     *  the modal has to be able to say. */
    duplicates: Map<string, DuplicateProject>;
  } | null>(null);

  useEffect(() => {
    void loadWorkspaces();
  }, [loadWorkspaces]);

  // Folded, the panel narrows to a rail of project chips rather than disappearing — which is what
  // it used to do, and what stopped being possible the moment the control that unfolds it moved
  // into the panel itself (onto its seam then, into `SidebarFoot` now). See `SIDEBAR_COLLAPSED`.
  //
  // The fold slides by the panel's width (`slideSidebar`): the width in the flow is the one asked
  // for and the animation carries the panel there; the full contents stay on screen for the whole
  // slide either way, and the chips only come in once a fold has landed.
  const asideRef = useRef<HTMLElement>(null);
  /** The column inside the panel that carries the same width — see the comment where it renders. */
  const asideBodyRef = useRef<HTMLDivElement>(null);
  const phase = useEdgeSlide(!collapsed, (opening) => slideSidebar(asideRef.current, sidebarWidth, opening));
  useEffect(() => {
    if (!over) return;
    const close = () => useShellFitStore.getState().setProjectsOver(false);
    const onPress = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      // Only a press on the window's own work: the panel's menus and dialogs are drawn on the page.
      if (target?.closest("[data-shell-work]") && !target.closest("#cf-sidebar")) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.activeElement === document.body || asideRef.current?.contains(document.activeElement)) close();
    };
    window.addEventListener("pointerdown", onPress, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [over]);
  const folded = collapsed;
  const chips = phase === "closed";
  const railWidth = folded ? SIDEBAR_COLLAPSED : sidebarWidth;


  const projects = activeWorkspaceId ? projectsByWorkspace[activeWorkspaceId] ?? [] : [];

  /** Pinned repositories and named groups — `sidebarLayoutStore`, one settings row per workspace. */
  const layout = useSidebarLayout(activeWorkspaceId);
  useEffect(() => {
    if (activeWorkspaceId) void useSidebarLayoutStore.getState().load(activeWorkspaceId);
  }, [activeWorkspaceId]);
  const sections = useMemo(() => sectionsOf(projects, layout), [projects, layout]);

  /** The list's own filter — name or path — for a workspace with more repositories than fit. */
  const [filter, setFilter] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const needle = filter.trim().toLowerCase();
  const matches = (p: Project) => !needle || p.name.toLowerCase().includes(needle) || p.local_path.toLowerCase().includes(needle);

  /**
   * The rows as drawn, top to bottom — what the hold's slot indices count. A folded group's rows are
   * not drawn and so not counted; filtered, every match is drawn whatever its group's fold says.
   */
  const visible = useMemo(
    () =>
      sections.flatMap((section) =>
        section.kind === "group" && section.group.collapsed && !needle ? [] : section.projects.filter(matches),
      ),
    // `matches` reads `needle`.
    [sections, needle],
  );
  /** Every repository in panel order, folded groups included — what the folded rail shows. */
  const ordered = useMemo(() => sections.flatMap((section) => section.projects), [sections]);

  // Branch, changes, ahead/behind and open pull requests for every row — see `repoSummaryStore`.
  useRepoSummaryPolling(projects, (p) => {
    const health = useMissingProjectsStore.getState();
    return health.missing.has(p.local_path) || health.notARepo.has(p.local_path);
  });

  /**
   * A drop from position `from` onto position `to` of `list` (a panel order), written into the one
   * `sort_order` the workspace has. Dropped among another section's rows, the repository joins that
   * section too — pinned, or filed in that group — since that is where it was put.
   */
  const moveInList = (list: Project[], from: number, to: number) => {
    const moved = list[from];
    const target = list[to];
    if (!moved || !target || !activeWorkspaceId) return;
    const base = projects.indexOf(target);
    void reorderProject(activeWorkspaceId, moved.id, projects.indexOf(moved) < base ? base + 1 : base);
    const store = useSidebarLayoutStore.getState();
    const targetPinned = layout.pinned.includes(target.id);
    if (targetPinned !== layout.pinned.includes(moved.id)) store.setPinned(activeWorkspaceId, moved.id, targetPinned);
    if (!targetPinned && (layout.groupOf[target.id] ?? null) !== (layout.groupOf[moved.id] ?? null)) {
      store.setGroup(activeWorkspaceId, moved.id, layout.groupOf[target.id] ?? null);
    }
  };

  /** Let go over another workspace (`MoveDropStrip`): the repository moves there instead. */
  const dropOnWorkspace = (list: Project[]) => (from: number, event: PointerEvent) => {
    const target = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>("[data-drop-workspace]")?.dataset.dropWorkspace;
    const moved = list[from];
    if (!target || !moved) return false;
    void moveProjectByDrop(moved, target);
    return true;
  };

  /**
   * Hold a repository down and it can be dragged into a new position.
   *
   * The order it writes is the *same* order Settings' project list drags around — `sort_order` on
   * the row, through the one `reorderProject` both call — so the two screens can never disagree
   * about what order the repositories are in. Settings keeps its drag handle and its few-pixel
   * threshold: there the rows are a list you rearrange, here they are repositories you open.
   *
   * The preview is a line at the drop point rather than the rail's sliding neighbours, because
   * these rows are not the same height — the open one is unfolded to its branches, stashes and
   * pull requests — and sliding a block that size around says far less than a line does.
   */
  // `reorderProject` takes a gap in the list *as it stands*, with the dragged row still in it; the
  // hold gesture reports a final position — `moveInList` does that conversion against the panel's
  // own order, which since pinning and groups is no longer `projects`.
  const reorder = useHoldReorder((from, to) => moveInList(visible, from, to), { onDropAt: dropOnWorkspace(visible) });

  /** Registers one repository. The path is always a verified repository root by the time it gets
   *  here — see `handleAddProject`.
   *
   *  The remote is recorded rather than left `null`, which is what it always used to be: it is
   *  what identifies this repository as the one a workspace already holds at some other path, and
   *  a row without it can only ever be compared by folder. */
  const importRepo = (repo: FoundRepo) =>
    addProject({
      workspace_id: activeWorkspaceId!,
      name: basename(repo.path),
      local_path: repo.path,
      remote_url: repo.remote_url,
      color: DEFAULT_WORKSPACE_COLOR,
      icon: "git-branch",
      ado_org: null,
      ado_project: null,
      ado_repo_id: null,
      github_owner: null,
      github_repo: null,
      github_host: null,
      gitlab_project: null,
      gitlab_host: null,
    });

  /**
   * Adds repositories, after asking what each picked folder actually is.
   *
   * **The picker takes as many folders as you like.** Repositories arrive in batches — a machine
   * set up for a new project, a client's twelve services — and picking them one dialog at a time
   * was the same six clicks repeated twelve times. Multi-select is the native dialog's own, so
   * `⌘`/`Ctrl`-clicking and shift-ranges work the way they do everywhere else.
   *
   * **Every pick is classified, and only git comes out the other side.** Everything about an open
   * project assumes its path is a repository *root*: `git status` and every diff run there, and the
   * file watcher watches it **recursively**. Handed a folder full of repositories, that became a
   * walk of every working tree in it at once — the report this replaces, where the app stopped
   * responding entirely rather than saying no. So a pick that is a repository is itself a
   * candidate, a pick that *holds* repositories contributes the ones inside it, and a pick that is
   * neither contributes nothing and is counted, so the dialog can say how many were dropped rather
   * than silently thinning the selection.
   *
   * **One repository is imported; several open the picker.** Confirming a single obvious choice is
   * a dialog that only ever gets dismissed, and importing eleven without showing them is the one
   * that is tidier to describe than to undo.
   */
  const handleAddProject = async () => {
    if (!activeWorkspaceId) return;
    const picked = await openDialog({
      directory: true,
      multiple: true,
      title: t("sidebar.addProject"),
    });
    const folders = Array.isArray(picked) ? picked : picked ? [picked] : [];
    if (folders.length === 0) return;

    const scans = await Promise.all(
      folders.map(async (folder) => {
        try {
          return { folder, scan: await scanFolder(folder) };
        } catch (e) {
          pushErrorToast(String(e));
          return null;
        }
      }),
    );

    const found: FoundRepo[] = [];
    let truncated = false;
    /** Picks that turned out to hold no repository at all — the count the toast reports. */
    let barren = 0;
    for (const entry of scans) {
      if (!entry) continue;
      truncated = truncated || entry.scan.truncated;
      if (entry.scan.is_repo) {
        found.push({
          name: basename(entry.folder),
          path: entry.folder,
          remote_url: entry.scan.remote_url,
        });
      } else if (entry.scan.repos.length > 0) {
        found.push(...entry.scan.repos);
      } else {
        barren += 1;
      }
    }
    // By path: picking a repository *and* the folder that contains it is an easy selection to make
    // by accident, and it would otherwise list the same repository twice.
    const repos = [...new Map(found.map((repo) => [repo.path, repo])).values()];

    if (repos.length === 0) {
      // Told apart deliberately: "there is nothing here" and "there are things here, none of them a
      // repository" are different mistakes, and the second is the one where the user picked a level
      // too high and needs to know that going one deeper would work. A folder so large the scan
      // stopped early gets its own answer rather than being reported as having no repositories —
      // which would be a cap presented as a finding.
      if (truncated) pushErrorToast(t("import.tooManyEntries"));
      else if (scans.every((entry) => entry?.scan.empty)) pushErrorToast(t("import.emptyFolder"));
      else pushErrorToast(t("import.noRepos"));
      return;
    }

    if (barren > 0) pushErrorToast(t("import.skippedNotRepos", { count: String(barren) }));

    // Every candidate in one round trip. The answer reads each project already in this workspace
    // off disk to find out which repository it *is*, so asking per candidate would redo that whole
    // pass for every repository in the folder.
    let duplicates: (DuplicateProject | null)[];
    try {
      duplicates = await findDuplicateProjects(
        activeWorkspaceId,
        repos.map((repo) => ({ path: repo.path, remote_url: repo.remote_url })),
      );
    } catch (e) {
      pushErrorToast(String(e));
      return;
    }

    if (repos.length === 1) {
      const [only] = repos;
      const [duplicate] = duplicates;
      if (duplicate) {
        pushErrorToast(
          t("import.duplicateRepo", { name: duplicate.name, path: duplicate.local_path }),
        );
        return;
      }
      await importRepo(only);
      return;
    }

    setFolderScan({
      folders,
      repos,
      truncated,
      duplicates: new Map(
        repos
          .map((repo, at) => [repo.path, duplicates[at]] as const)
          // `!= null` rather than `!== null`: a short answer would otherwise slip an `undefined`
          // through the cast and into the map, where every reader treats a key's presence as
          // meaning there *is* a duplicate to name.
          .filter((pair): pair is readonly [string, DuplicateProject] => pair[1] != null),
      ),
    });
  };

  return (
    // `relative` is kept as the containing block for anything the panel positions absolutely; the
    // fold toggle that used to ride the seam here was one such thing (it is in the status bar
    // now — `SidebarFoldButton`), the `aside` itself is not positioned.
    <div
      className={`relative flex shrink-0 ${lifted ? "z-20" : ""}`}
      // Over the work, the row keeps the room of the chips and the panel spills over what is beside.
      style={lifted ? { width: SIDEBAR_COLLAPSED + 1 } : undefined}
    >
      <aside
        id="cf-sidebar"
        // The fold is instant: a width tween relaid out the whole window on every frame of it, for a
        // gesture whose result is the only thing anyone looks at. Its contents fade in instead.
        style={{ width: railWidth }}
        // No `border-r`. The `ResizeHandle` after this draws the seam already, and the border put a
        // second line hard against the sidebar's edge — so the pair read as one thick divider whose
        // live half sat off to the right, against the panel it isn't part of. Dropping it leaves one
        // line, centred in the handle's own six pixels, with equal space to each panel.
        //
        // `id`: what the fold button names in `aria-controls` — `SidebarFoldButton`, in the status
        // bar. That button rode this seam as a disc until 2026-09-26, half over the content, and
        // collided with whatever an app drew against the seam (the Editor's activity rail,
        // Settings' nav).
        //
        // `cf-sidebar-zone` in both states: the whole panel is still that button's hover target —
        // put the pointer anywhere on it and the glyph under it takes the accent colour, which is
        // how a control this small gets found (the user kept the cue when the button moved, and
        // asked for the colour alone: no ring, no pulse). Its own
        // class rather than `cf-fold-zone`, which Settings' nav wears for its own toggle: the bar
        // is no sibling of either, so `index.css` reaches it through the frame with `:has()`, and a
        // shared class would have lit this button from that nav. See `index.css`.
        ref={asideRef}
        className={`cf-sidebar-zone flex shrink-0 flex-col overflow-hidden ${lifted && phase !== "closed" ? "cf-panel-over" : ""}`}
      >
        {/* Laid out at the width the panel is *heading for* rather than the width it currently is.
            The outer eases; this doesn't — so the contents are clipped by the fold instead of
            reflowing inside it. Reflowing is what made a plain width animation look broken: on the
            way open, every project row spent the first frames laid out at 50px, wrapping its name
            and its hover actions onto three lines before snapping back. The AI panel gets this for
            free by unmounting; a panel that folds to a rail instead of vanishing has to say it. */}
        <div ref={asideBodyRef} style={{ width: chips ? SIDEBAR_COLLAPSED : sidebarWidth }} className="flex min-h-0 flex-1 flex-col">
          {/* Above the first repository, and outside the scroller below it. Outside because the
              switcher names what that list *is* — a heading that scrolled away with the rows it
              heads would leave the panel unlabelled exactly when it is longest. Its menu escapes
              the panel by being portalled; see `WorkspaceSwitcher`. */}
          <div className={`flex shrink-0 pt-3 ${chips ? "justify-center px-2" : "px-3"}`}>
            <WorkspaceSwitcher collapsed={chips} />
          </div>
          {/* Folded: a short centred rule with real room under it, not a full-width one with 8px.
              Both halves of that matter. Edge to edge across a 50px rail, the line reads as a
              divider *within* one list rather than as the break between the workspace and the
              repositories in it — which is the same call the app rail makes under its own workspace
              tile, and the same width. And the room is `mb-3` because the active project chip wears
              a `ring-2` with `ring-offset-2`: its drawn edge stands 4px outside its box, so 8px of
              margin came out as 4px of daylight and the first folder looked tucked under the tile.
              Nothing else in the rail has a ring, which is why only the first one looked wrong. */}
          <div
            className={
              chips
                ? "mx-auto my-2 h-px w-5 shrink-0 bg-[var(--cf-border)]"
                : "mx-3 my-2 h-px shrink-0 bg-[var(--cf-border)]"
            }
          />

          {chips ? (
            // Padding on all four sides, and it is not spacing — it is clearance for a box-shadow.
            // The active chip is marked with `ring-2 ring-offset-2`, which Tailwind implements as
            // two stacked box-shadows standing 4px outside the chip's own box. Box-shadows don't
            // contribute scrollable overflow, so a scroll container doesn't grow for them: it just
            // cuts them off at its padding box. Flush against the edges, the first chip's ring came
            // out sliced flat on top and reduced to two vertical slivers at the sides — which reads
            // exactly like the chip sliding under whatever is above it. `px-0.5` rather than `px-1`
            // so the ring still closes once enough projects bring the scrollbar in and take 10px of
            // the 50px with it.
            <div className="cf-panel-in min-h-0 flex-1 overflow-y-auto px-0.5 pb-3 pt-1">
              <CollapsedProjects
                sections={sections}
                onAdd={handleAddProject}
                onReorder={(from, to) => moveInList(ordered, from, to)}
                onDropAt={dropOnWorkspace(ordered)}
              />
            </div>
          ) : (
            // `layoutScroll`: the rows' slides are measured against this scroller, so a list scrolled
            // down does not send them in from where they would be unscrolled.
            <motion.div layoutScroll data-tour="projects-panel" className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
              <div data-tour="projects-header" className="mb-1 flex items-center justify-between px-1">
                {/* The list heading carries the hint, because the rows themselves cannot: a native
                    `title` surfaces after about a second and a half of hover, which lands squarely
                    inside the gesture it would be describing — on the way to the hold while it is
                    still counting, or on top of the row a moment after it has been picked up,
                    depending on where `HOLD_MS` sits. Either way it arrives at the one moment it is
                    in the way, and unlike this app's own `Tooltip` a native one has no `pointerdown`
                    to dismiss it. Hovering a heading is part of no gesture. */}
                <span
                  title={t("sidebar.reorderHint")}
                  className="text-[11px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]"
                >
                  {t("sidebar.projects")}
                </span>
                <div data-tour="projects-actions" className="flex items-center gap-0.5">
                  <button
                    onClick={() => {
                      if (filterOpen) setFilter("");
                      setFilterOpen((v) => !v);
                    }}
                    aria-pressed={filterOpen}
                    className={`flex h-[22px] w-[22px] items-center justify-center rounded-md hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] ${
                      filterOpen || needle ? "text-[var(--cf-accent)]" : "text-[var(--cf-text-muted)]"
                    }`}
                    title={t("sidebar.filterProjects")}
                  >
                    <Search size={13} />
                  </button>
                  {/* The three ways a repository gets here, left to right: made from a template,
                      cloned, or found on disk. The first took the place of "review a PR from its
                      link" (the user's call, 2026-09-26) — that one lives on in the assistant's "+"
                      menu, the command palette and ⌘⇧L, where a link is what you already have in
                      hand. */}
                  <button
                    onClick={openProjectInit}
                    data-tour="project-init"
                    className="flex h-[22px] w-[22px] items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
                    title={`${t("scaffold.open")}\n${t("scaffold.openHint")}`}
                  >
                    <Rocket size={13} />
                  </button>
                  <button
                    onClick={openCloneModal}
                    data-tour="clone-repo"
                    className="flex h-[22px] w-[22px] items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
                    title={t("sidebar.cloneRepo")}
                  >
                    <GitBranchPlus size={13} />
                  </button>
                  <button
                    onClick={handleAddProject}
                    data-tour="add-project"
                    className="flex h-[22px] w-[22px] items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
                    title={t("sidebar.addProject")}
                  >
                    <Plus size={14} />
                  </button>
                </div>
              </div>

              {filterOpen && (
                <div className="mb-1.5 px-1">
                  <input
                    autoFocus
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        setFilter("");
                        setFilterOpen(false);
                      }
                    }}
                    placeholder={t("sidebar.filterProjects")}
                    aria-label={t("sidebar.filterProjects")}
                    className={fieldClass({ size: "sm", className: "w-full" })}
                  />
                </div>
              )}
              <div ref={reorder.listRef} className="space-y-0.5">
                {/* One group, so a row whose own render did not change still slides when a tree
                    above it opens or closes. */}
                <LayoutGroup>
                  {(() => {
                    // Slot indices run over the drawn rows only, in drawing order — `visible`.
                    let slot = 0;
                    return sections.map((section) => {
                      const rows = section.projects.filter(matches);
                      const folded = section.kind === "group" && section.group.collapsed && !needle;
                      if (needle && rows.length === 0) return null;
                      const key = section.kind === "group" ? section.group.id : section.kind;
                      return (
                        <div key={key} className="space-y-0.5">
                          {section.kind === "pinned" && <PinnedHeader />}
                          {section.kind === "group" && activeWorkspaceId && (
                            <GroupHeader workspaceId={activeWorkspaceId} group={section.group} count={section.projects.length} />
                          )}
                          {/* The ungrouped rest gets a rule, not a heading, once anything sits above it. */}
                          {section.kind === "rest" && rows.length > 0 && sections.length > 1 && (
                            <div className="mx-1 my-1.5 h-px bg-[var(--cf-border)]" />
                          )}
                          {!folded &&
                            (section.kind === "group" && rows.length > 0 ? (
                              // The same band the folded rail wraps a group's chips in, round its
                              // rows only — the header stays outside, on the panel.
                              <div
                                className="space-y-0.5 rounded-[10px] p-[3px]"
                                style={groupBandStyle(section.group)}
                              >
                                {rows.map((project) => (
                                  <ProjectRow key={project.id} project={project} at={slot++} reorder={reorder} canReorder={!needle} />
                                ))}
                              </div>
                            ) : (
                              rows.map((project) => (
                                <ProjectRow key={project.id} project={project} at={slot++} reorder={reorder} canReorder={!needle} />
                              ))
                            ))}
                        </div>
                      );
                    });
                  })()}
                </LayoutGroup>
                {projects.length === 0 && (
                  <p className="px-1.5 py-1 text-[12px] text-[var(--cf-text-muted)]">{t("sidebar.noProjects")}</p>
                )}
                {projects.length > 0 && needle && visible.length === 0 && (
                  <p className="px-1.5 py-1 text-[12px] text-[var(--cf-text-muted)]">{t("sidebar.filterNoMatch")}</p>
                )}
              </div>
            </motion.div>
          )}

          <SidebarFoot collapsed={chips} />
        </div>
        {reorder.drag && activeWorkspaceId && (
          <MoveDropStrip projectWorkspaceId={activeWorkspaceId} anchor={asideRef.current?.getBoundingClientRect() ?? null} />
        )}

        {folderScan && (
          <ImportReposModal
            folders={folderScan.folders}
            repos={folderScan.repos}
            duplicates={folderScan.duplicates}
            truncated={folderScan.truncated}
            onImport={async (picked) => {
              // Sequential rather than `Promise.all`: each add writes the project list and the
              // last one wins as the active project, and a race decides which. In order, "the
              // last one you picked is the one you land on" is at least a rule.
              for (const repo of picked) await importRepo(repo);
            }}
            onClose={() => setFolderScan(null)}
          />
        )}
        {cloneModalOpen && activeWorkspaceId && (
          <CloneRepoModal workspaceId={activeWorkspaceId} onClose={closeCloneModal} />
        )}
      </aside>
      {/* Folded, there is nothing to drag: the panel is exactly one chip wide by definition, and a
          live handle there would let someone drag it to a width the names are still hidden at. The
          stored width is untouched, so unfolding returns to it. */}
      {folded ? (
        // One pixel of nothing where the handle stands unfolded, so the sheet keeps the same
        // distance from the panel in both states. It lent the fold button its hover reach until the
        // button left the seam (2026-09-26); now it is only the spacing.
        <div className="w-px shrink-0" />
      ) : (
        <ResizeHandle
          axis="x"
          value={sidebarWidth}
          min={SIDEBAR_MIN}
          max={SIDEBAR_MAX}
          onChange={(w) => setSize("sidebarWidth", w)}
          onCommit={(w) => commitSize("sidebarWidth", w)}
          // The drag moves the two widths in the DOM and tells the store once, when it ends: this
          // component is the largest in the window and a render of it per frame was the drag's cost.
          live={(w) => {
            if (asideRef.current) asideRef.current.style.width = `${w}px`;
            if (asideBodyRef.current) asideBodyRef.current.style.width = `${w}px`;
          }}
          // Dragged well past the minimum it folds to its chips, as the fold button and the status
          // bar's toggle do — and unfolds at the width it had before the drag (user ask, 2026-11-23).
          onDragChange={(dragging) => {
            if (dragging) sidebarDragFrom.current = sidebarWidth;
          }}
          collapseBeyond={80}
          onCollapse={() => {
            setSize("sidebarWidth", sidebarDragFrom.current);
            commitSize("sidebarWidth", sidebarDragFrom.current);
            if (!projectsFolded()) toggleProjects();
          }}
          seamless
        />
      )}
    </div>
  );
}

/** A repository's monogram at pill size, for the "it came back" pill — see `ReturnBurst`. */
function RepoMark({ project }: { project: Project }) {
  return (
    <span
      aria-hidden
      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] text-[10.5px] font-bold"
      style={monogramStyle(project.color)}
    >
      {monogram(project.name)}
    </span>
  );
}
