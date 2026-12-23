import { useEffect, useMemo } from "react";
import { ChevronRight, Code2, Globe, FolderGit2, GitBranch, History, Layers, Network, Route, ShieldCheck, SquareAsterisk, type LucideIcon } from "lucide-react";
import { REPO_VIEWS, useUiStore, type MainView } from "../../state/uiStore";
import { useRepoStore } from "../../state/repoStore";
import { pipelinesAvailable, useVcsConnectionsStore } from "../../state/vcsConnectionsStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { usePreferencesStore } from "../../state/preferencesStore";
import { useReviewerStore } from "../../state/reviewerStore";
import { ActiveMarker, ActivePill } from "../common/ActivePill";
import { Kbd } from "../common/Button";
import { Tooltip } from "../common/Tooltip";
import { useT } from "../../state/languageStore";
import { useShortcutsStore } from "../../state/shortcutsStore";
import { chordLabel } from "../../lib/keys";
import { heldBadge, positionalBinding, useHeldHint } from "../../lib/positionalHints";
import { monogram, monogramStyle } from "../../lib/monogram";
import type { ShortcutId } from "../../lib/shortcuts";
import type { TranslationKey } from "../../lib/i18n/translations";
import { APPS } from "../../lib/railApps";
import { StageChip } from "../common/StageChip";
import { setChromeSlot } from "./ChromeSlot";
import { WORKSPACE_ICONS } from "./WorkspaceGlyph";
import { useLayoutStore } from "../../state/layoutStore";
import { useShellFitStore } from "../../state/shellFitStore";
import { HoldProgress, useHoldReorder, type HoldReorder } from "../../lib/holdReorder";
import { moveVisibleRepoTab, orderedRepoTabs } from "../../lib/repoTabOrder";

export interface Tab {
  id: MainView;
  labelKey: TranslationKey;
  icon: LucideIcon;
  shortcut: ShortcutId;
  /** A tab still settling wears the word beside its label — see `StageChip`. */
  stage?: "beta";
  /** What the stage means for this tab, as the chip's tooltip. */
  stageHintKey?: TranslationKey;
}

const TABS: Tab[] = [
  { id: "graph", labelKey: "tabbar.graph", icon: History, shortcut: "view.graph" },
  { id: "changes", labelKey: "tabbar.changes", icon: GitBranch, shortcut: "view.changes" },
  { id: "editor", labelKey: "tabbar.editor", icon: Code2, shortcut: "view.editor" },
];

const PIPELINES_TAB: Tab = { id: "pipelines", labelKey: "tabbar.pipelines", icon: Route, shortcut: "view.pipelines" };

/** Right after Editor, where the user asked for it — and only while switched on in Settings. */
const REVIEWER_TAB: Tab = {
  id: "reviewer",
  labelKey: "tabbar.reviewer",
  icon: ShieldCheck,
  shortcut: "view.reviewer",
  // Wore "beta" from 2026-10-04 until the user took it off on 2026-10-09.
};

/** The repository map, after the Revisor (which the user placed right after Editor). */
const CODEMAP_TAB: Tab = { id: "codemap", labelKey: "tabbar.codemap", icon: Network, shortcut: "view.codemap" };

/** «Entorno», after the map: the repository's env files compared (user, 2026-10-23). */
const ENV_TAB: Tab = { id: "env", labelKey: "tabbar.env", icon: SquareAsterisk, shortcut: "view.env" };

export const ALL_TABS: Tab[] = [...TABS, REVIEWER_TAB, CODEMAP_TAB, ENV_TAB, PIPELINES_TAB];

/**
 * The colour of the dot the Revisor tab wears: the selected repository's last review. Nothing while
 * it has never been reviewed, and nothing while a review runs — the tab's own content says that.
 */
function useReviewerDot(projectId: string | undefined): string | null {
  const run = useReviewerStore((s) => (projectId ? s.runs[projectId] : undefined));
  const summary = run?.summary;
  if (!summary || summary.status === "cancelled") return null;
  if (summary.status === "passed") return "var(--cf-success)";
  return summary.status === "failed" ? "var(--cf-danger)" : "var(--cf-warning)";
}

/**
 * Staged + unstaged + untracked + conflicted, counted by path so a file that is both staged and
 * modified again counts once — the number a person would give if asked "how many files changed".
 */
function useUncommittedCount(): number {
  const status = useRepoStore((s) => s.status);
  return useMemo(() => {
    if (!status) return 0;
    const paths = new Set<string>();
    for (const list of [status.staged, status.unstaged, status.untracked, status.conflicted]) {
      for (const entry of list) paths.add(entry.path);
    }
    return paths.size;
  }, [status]);
}

function TabButton({ tab, active, shown, compact, badge, dot, reorder, index }: {
  tab: Tab; /** On screen beside the one being worked in. */ shown: boolean; /** Icon alone, for want of room. */ compact: boolean; active: boolean; badge?: number; dot?: string | null; reorder: HoldReorder; index: number;
}) {
  const setActiveView = useUiStore((s) => s.setActiveView);
  const t = useT();
  const overrides = useShortcutsStore((s) => s.overrides);
  const held = useHeldHint();
  const Icon = tab.icon;
  // The key that reaches it: its own, if the user gave it one, else ⌘ and where it sits (`tab.N`).
  const binding = positionalBinding(tab.shortcut, "tab", index + 1, overrides);
  const key = binding ? chordLabel(binding) : null;

  return (
    <Tooltip label={t(tab.labelKey)} description={t("tabbar.reorderHint")}
      disabled={reorder.arming !== null || reorder.drag !== null}
      trailing={key ? <Kbd>{key}</Kbd> : undefined}>
      <button
        data-reorder={tab.id}
        onPointerDown={(e) => reorder.beginHold(e, index, tab.id)}
        onClick={() => { if (!reorder.swallowsClick()) setActiveView(tab.id); }}
        data-tour={`tab-${tab.id}`}
        aria-current={active ? "page" : undefined}
        aria-label={t(tab.labelKey)}
        style={reorder.drag?.key === tab.id ? {
          transform: `translateX(${reorder.drag.dx}px)`, zIndex: 2,
          background: "var(--cf-surface)", boxShadow: "0 0 0 1px var(--cf-accent), 0 4px 12px #0003",
        } : undefined}
        className={`relative flex h-7 shrink-0 touch-none select-none items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium transition-colors ${
          active || shown
            ? "text-[var(--cf-text)]"
            : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
        }`}
      >
        {reorder.arming === tab.id && <HoldProgress shape="bar" />}
        {/* ⌘ held for a moment: the number that opens it, the way browsers and editors show theirs. */}
        {held === "tabs" && binding && !reorder.drag && (
          <span
            aria-hidden
            className="pointer-events-none absolute -right-1 -top-1 z-[4] flex h-[16px] min-w-[16px] items-center justify-center rounded-[5px] bg-[var(--cf-accent-fill)] px-1 text-[10.5px] font-semibold leading-none text-[var(--cf-on-accent,#fff)] shadow-[0_1px_3px_rgba(0,0,0,0.3)]"
          >
            {heldBadge(binding, "tabs")}
          </span>
        )}
        {/* The same lifted sheet the active project and the active app wear: one way to say
            "selected" across the frame. */}
        {active && <ActivePill layoutId="cf-tab-pill" variant="raised" />}
        {/* And a short bar in the accent at its start, the way the projects panel marks the open
            repository. Under some themes the lifted sheet is a shade on a shade, and which view is
            open stopped being obvious (user report, 2026-10-01); a rule along its foot, the first
            answer, looked wrong there ("abajo se ve mal"). */}
        {active && <ActiveMarker layoutId="cf-tab-mark" color="var(--cf-accent-fill)" className="left-0 inset-y-1.5" />}
        <span className="relative flex items-center gap-1.5">
          <Icon size={14} />
          {(!compact || active) && t(tab.labelKey)}
          {tab.stage && (
            <StageChip stage={tab.stage} size="sm" title={tab.stageHintKey ? t(tab.stageHintKey) : undefined} />
          )}
          {dot && <span aria-hidden className="h-[7px] w-[7px] rounded-full" style={{ background: dot }} />}
          {badge !== undefined && badge > 0 && (
            <span
              title={t("tabbar.uncommittedCount", { n: badge })}
              className="flex h-[17px] min-w-[18px] items-center justify-center rounded-full bg-[color-mix(in_oklab,var(--cf-warning)_16%,transparent)] px-1.5 text-[11px] font-semibold tabular-nums text-[var(--cf-warning)]"
            >
              {badge}
            </span>
          )}
        </span>
      </button>
    </Tooltip>
  );
}

/** Under this window width the tabs are their icons, and only the open one keeps its name. */
const TABS_COMPACT_UNDER = 1180;

function RepositoryTabs({ activeView, reviewerEnabled, pipelinesEnabled, uncommitted, reviewerDot }: {
  activeView: MainView; reviewerEnabled: boolean; pipelinesEnabled: boolean; uncommitted: number; reviewerDot: string | null;
}) {
  const order = useLayoutStore((s) => s.repoTabOrder);
  const beside = useUiStore((s) => s.beside);
  const compact = useShellFitStore((s) => s.width > 0 && s.width < TABS_COMPACT_UNDER);
  const setOrder = useLayoutStore((s) => s.setRepoTabOrder);
  const all = orderedRepoTabs(ALL_TABS, order);
  const tabs = all.filter((tab) => (tab.id !== "reviewer" || reviewerEnabled) && (tab.id !== "pipelines" || pipelinesEnabled));
  const reorder = useHoldReorder((from, to) => setOrder(moveVisibleRepoTab(all, tabs, from, to)), { axis: "x" });
  const drag = reorder.drag;
  return (
    <div ref={reorder.listRef} data-tour="repo-tabs" className="relative flex min-w-0 items-center gap-0.5">
      {drag && drag.to !== drag.from && (
        <span aria-hidden className="pointer-events-none absolute inset-y-0 z-[3] w-0.5 rounded bg-[var(--cf-accent)]"
          style={{ left: drag.ghost.left + (drag.to > drag.from ? drag.ghost.width : 0) }} />
      )}
      {tabs.map((tab, index) => (
        <TabButton key={tab.id} tab={tab} index={index} reorder={reorder}
          active={tab.id === activeView} shown={beside.includes(tab.id)} compact={compact} badge={tab.id === "changes" ? uncommitted : undefined}
          dot={tab.id === "reviewer" ? reviewerDot : undefined} />
      ))}
    </div>
  );
}

/**
 * What the title row says about where you are.
 *
 * On a repository view: the repository (its monogram and name) and the tabs that follow it. On a
 * workspace app: the workspace and the app's name — and the app's own top-level controls, through
 * `ChromeSlot`. Before this, the tab bar stayed on screen with nothing selected while an app was
 * open, and the only thing saying which of the two scopes a screen followed was an icon with a
 * tooltip. Written out, "code-flow ›" and "CodeFlow › Cliente API" answer it at a glance; the
 * workspace crumb is also the way back to the graph, the same door the rail's workspace tile is.
 */
export function ChromeScope() {
  const activeView = useUiStore((s) => s.activeView);
  const apiWorkspace = useUiStore((s) => s.apiWorkspace);
  const returnToRepo = useUiStore((s) => s.returnToRepo);
  const project = useWorkspaceStore((s) => s.activeProject());
  const workspace = useWorkspaceStore((s) => s.workspaces.find((w) => w.id === s.activeWorkspaceId) ?? null);
  const connections = useVcsConnectionsStore();
  const uncommitted = useUncommittedCount();
  const reviewerEnabled = usePreferencesStore((s) => s.reviewerEnabled);
  const reviewerDot = useReviewerDot(project?.id);
  // The dot answers for the repository as soon as it is selected, not only once its tab was opened:
  // the last review is read from disk — a file read and two cheap calls, and only with the Revisor on.
  useEffect(() => {
    if (!reviewerEnabled || !project) return;
    if (useReviewerStore.getState().suggestions[project.id]) return;
    void useReviewerStore.getState().loadProject(project).catch(() => {});
  }, [reviewerEnabled, project]);
  const tight = useShellFitStore((s) => s.width > 0 && s.width < 900);
  const several = useUiStore((s) => s.beside.length > 0);
  const t = useT();

  if (REPO_VIEWS.includes(activeView)) {
    return (
      <div className="flex min-w-0 items-center gap-1">
        <Tooltip
          label={project ? t("tabbar.scopeRepositoryHint", { name: project.name }) : t("tabbar.scopeRepositoryNone")}
        >
          <span
            aria-label={t("tabbar.scopeRepository")}
            className="flex h-7 min-w-0 shrink-0 cursor-default select-none items-center gap-2 pl-1 pr-1 text-[13px] font-semibold text-[var(--cf-text)]"
          >
            {project ? (
              <span
                aria-hidden
                className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[6px] text-[10.5px] font-bold tracking-[0.02em]"
                style={monogramStyle(project.color)}
              >
                {monogram(project.name)}
              </span>
            ) : (
              <FolderGit2 size={15} className="shrink-0 text-[var(--cf-text-muted)]" />
            )}
            <span className={`truncate ${tight ? "max-w-[110px]" : "max-w-[220px]"}`}>{project?.name ?? t("tabbar.scopeRepository")}</span>
          </span>
        </Tooltip>
        <ChevronRight size={14} className="shrink-0 text-[var(--cf-text-faint)]" />
        <RepositoryTabs activeView={activeView} reviewerEnabled={reviewerEnabled}
          pipelinesEnabled={pipelinesAvailable(project, connections)} uncommitted={uncommitted} reviewerDot={reviewerDot} />
      </div>
    );
  }

  const app = APPS.find((a) => a.id === activeView && (a.workspace === undefined || a.workspace === apiWorkspace));
  const color = workspace?.color ?? "var(--cf-accent)";
  const AppIcon = app?.icon;
  return (
    <div className="flex min-w-0 items-center gap-1">
      <Tooltip
        label={
          app?.global
            ? t("tabbar.scopeGlobalHint")
            : workspace
              ? t("tabbar.scopeWorkspaceHint", { name: workspace.name })
              : t("tabbar.scopeWorkspaceNone")
        }
        description={t("tabbar.scopeWorkspaceReset")}
      >
        <button
          onClick={returnToRepo}
          className="flex h-7 min-w-0 shrink-0 items-center gap-2 rounded-md pl-1 pr-2 text-[13px] font-semibold text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
        >
          <span
            aria-hidden
            className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[6px]"
            style={monogramStyle(app?.global ? "var(--cf-text-muted)" : color)}
          >
            {/* The workspace's own glyph, as on the rail's tile — `Layers` only when it has none. An
                app that belongs to no workspace says so instead of naming the active one: its rows
                stay the same when the workspace changes, and the crumb should not suggest otherwise. */}
            {(() => {
              const Icon = app?.global ? Globe : (workspace && WORKSPACE_ICONS[workspace.icon]) || Layers;
              return <Icon size={12} />;
            })()}
          </span>
          <span className="max-w-[200px] truncate">
            {app?.global ? t("tabbar.scopeGlobal") : workspace?.name ?? t("tabbar.scopeWorkspace")}
          </span>
        </button>
      </Tooltip>
      <ChevronRight size={14} className="shrink-0 text-[var(--cf-text-faint)]" />
      {app && AppIcon && (
        <span className="flex h-7 shrink-0 items-center gap-2 px-1 text-[13px] font-semibold text-[var(--cf-text)]">
          <AppIcon size={15} className="text-[var(--cf-accent)]" />
          {t(app.labelKey)}
          {app.stage && (
            <StageChip stage={app.stage} title={app.stageHintKey ? t(app.stageHintKey) : undefined} />
          )}
        </span>
      )}
      {/* With several apps on screen each has its own strip for these. */}
      {!several && <span ref={setChromeSlot} className="ml-2 flex min-w-0 items-center gap-2" />}
    </div>
  );
}
