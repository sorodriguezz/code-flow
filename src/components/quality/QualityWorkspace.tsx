/**
 * «Estado del commit» › «Workspace» — every repository of the workspace with what was verified on
 * it, and the checks that belong to no repository.
 *
 * It asks nothing of the network: verdicts come from what the checks already kept, and a
 * repository's pipeline shows only when the Pipelines tab has fetched one this session — a row
 * with no pipeline says nothing rather than fetching thirty.
 *
 * A row is a door: it opens that repository's own «Estado del commit», here.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { BadgeCheck, CircleAlert, CircleCheck, CircleDashed, GitBranch, TriangleAlert, Workflow, type LucideIcon } from "lucide-react";
import { EmptyState } from "../common/EmptyState";
import { Tooltip } from "../common/Tooltip";
import { chipClass, rowClass, sectionLabelClass, type ChipTone } from "../common/recipes";
import { useLanguageStore, useT } from "../../state/languageStore";
import { useUiStore } from "../../state/uiStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { useCiStore } from "../../state/ciStore";
import { ensureLastOpenedLoaded, lastOpenedNow } from "../../lib/projectLastOpened";
import { ago } from "../../lib/relativeAgo";
import { qualityWorkspace } from "../../lib/tauri/qualityCommands";
import { SOURCE_ICON, SOURCE_LABEL, STATUS_LABEL, STATUS_TONE, type Verdict } from "../../lib/quality/model";
import { looseSubject, repos, troubled, type WorkspaceRepo } from "../../lib/quality/workspace";
import type { QualityRun, QualityWorkspace as WorkspaceChecks } from "../../types/quality";
import type { PipelineRun } from "../../types/domain";
import type { TranslationKey } from "../../lib/i18n/translations";

const NOTHING: WorkspaceChecks = { projects: [], loose: [] };

const VERDICT_LABEL: Record<Verdict, TranslationKey> = {
  passed: "quality.verdict.passed",
  failed: "quality.verdict.failed",
  error: "quality.verdict.error",
  unverified: "quality.verdict.unverified",
};
const VERDICT_TONE: Record<Verdict, ChipTone> = { passed: "ok", failed: "bad", error: "warn", unverified: "neutral" };
const VERDICT_ICON: Record<Verdict, LucideIcon> = {
  passed: CircleCheck,
  failed: CircleAlert,
  error: TriangleAlert,
  unverified: CircleDashed,
};

const PIPELINE_TONE: Record<PipelineRun["status"], ChipTone> = {
  queued: "neutral",
  running: "info",
  success: "ok",
  warning: "warn",
  failed: "bad",
  cancelled: "neutral",
  skipped: "neutral",
};
const PIPELINE_LABEL: Record<PipelineRun["status"], TranslationKey> = {
  queued: "quality.ws.pipeline.queued",
  running: "quality.ws.pipeline.running",
  success: "quality.ws.pipeline.success",
  warning: "quality.ws.pipeline.warning",
  failed: "quality.ws.pipeline.failed",
  cancelled: "quality.ws.pipeline.cancelled",
  skipped: "quality.ws.pipeline.skipped",
};

/** `reload` changes when the toolbar's «Volver a leer» is pressed; `onOpenRepo` goes back to one repository's checks. */
export function QualityWorkspace({ reload, onOpenRepo }: { reload: number; onOpenRepo: () => void }) {
  const t = useT();
  const locale = useLanguageStore((s) => s.language);
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const projects = useWorkspaceStore((s) => (s.activeWorkspaceId ? s.projectsByWorkspace[s.activeWorkspaceId] : undefined));
  const runsByProject = useCiStore((s) => s.runsByProject);
  const [checks, setChecks] = useState<WorkspaceChecks>(NOTHING);
  const [opened, setOpened] = useState(lastOpenedNow());

  const load = useCallback(async () => {
    if (!workspaceId) return;
    setChecks(await qualityWorkspace(workspaceId).catch(() => NOTHING));
  }, [workspaceId]);

  useEffect(() => {
    void load();
    void ensureLastOpenedLoaded().then(() => setOpened(lastOpenedNow()));
    const changed = listen("quality:changed", () => void load());
    return () => {
      void changed.then((off) => off()).catch(() => {});
    };
  }, [load, reload]);

  const rows = useMemo(() => repos(projects ?? [], checks.projects, runsByProject, opened), [projects, checks.projects, runsByProject, opened]);

  if (!workspaceId) return <EmptyState icon={BadgeCheck} title={t("quality.ws.noWorkspace")} />;

  const openRepo = (repo: WorkspaceRepo, view: "status" | "pipelines") => {
    useWorkspaceStore.getState().setActiveProject(repo.project.id);
    if (view === "status") onOpenRepo();
    else useUiStore.getState().setActiveView("pipelines");
  };

  const openLoose = (run: QualityRun) => {
    if (run.source === "api_tests") useUiStore.getState().openApiWorkspace("requests");
    else if (run.source === "images") useUiStore.getState().setActiveView("containers");
    else if (run.source === "design" || run.source === "design_diff") useUiStore.getState().setActiveView("design");
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6" data-tour="quality-workspace">
      <div className="mx-auto max-w-[860px]">
        <p className="px-1.5 pt-3 text-[12px] leading-snug text-[var(--cf-text-muted)]">{t("quality.ws.hint")}</p>

        <section className="mt-2">
          <h3 className={sectionLabelClass}>
            {t("quality.ws.repos")}
            {rows.length > 0 && <span className="font-mono text-[10.5px] font-normal normal-case tracking-normal text-[var(--cf-text-muted)]">{rows.length}</span>}
          </h3>
          {rows.length === 0 ? (
            <p className="flex items-center gap-2 px-2 py-2 text-[12.5px] text-[var(--cf-text-muted)]">
              <GitBranch size={14} className="shrink-0 text-[var(--cf-text-faint)]" />
              {t("quality.ws.noRepos")}
            </p>
          ) : (
            <ul className="space-y-0.5">
              {rows.map((repo) => (
                <RepoRow key={repo.project.id} repo={repo} locale={locale} onOpen={openRepo} />
              ))}
            </ul>
          )}
        </section>

        {checks.loose.length > 0 && (
          <section className="mt-4">
            <h3 className={sectionLabelClass}>
              {t("quality.ws.loose")}
              <span className="font-mono text-[10.5px] font-normal normal-case tracking-normal text-[var(--cf-text-muted)]">{checks.loose.length}</span>
            </h3>
            <p className="-mt-0.5 mb-1.5 px-1.5 text-[11.5px] leading-snug text-[var(--cf-text-muted)]">{t("quality.ws.looseHint")}</p>
            <ul className="space-y-0.5">
              {checks.loose.map((run) => {
                const Icon = SOURCE_ICON[run.source] ?? BadgeCheck;
                return (
                  <li key={run.id}>
                    <button type="button" className={rowClass(false, "min-h-[38px] py-1.5")} onClick={() => openLoose(run)}>
                      <Icon size={14} className="shrink-0 text-[var(--cf-text-muted)]" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{looseSubject(run.subject) || t(SOURCE_LABEL[run.source])}</span>
                        <span className="block truncate text-[11.5px] text-[var(--cf-text-muted)]">
                          {[t(SOURCE_LABEL[run.source]), run.summary].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                      <span className={chipClass(STATUS_TONE[run.status])}>{t(STATUS_LABEL[run.status])}</span>
                      <span className="w-14 shrink-0 text-right text-[11px] text-[var(--cf-text-faint)]">{ago(secondsSince(run.createdAt), locale)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

function secondsSince(when: string): number {
  // SQLite's `datetime('now')` is UTC without a zone; an ISO stamp carries its own.
  const at = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(when) ? when : `${when.replace(" ", "T")}Z`);
  return Number.isFinite(at) ? Math.max(0, Math.round((Date.now() - at) / 1000)) : 0;
}

function RepoRow({
  repo,
  locale,
  onOpen,
}: {
  repo: WorkspaceRepo;
  locale: string;
  onOpen: (repo: WorkspaceRepo, view: "status" | "pipelines") => void;
}) {
  const t = useT();
  const VerdictIcon = repo.verdict ? VERDICT_ICON[repo.verdict] : null;
  return (
    <li className="flex items-center gap-1">
      <Tooltip label={t("quality.ws.openStatus")}>
        <button type="button" className={rowClass(false, "min-h-[44px] flex-1 py-1.5")} onClick={() => onOpen(repo, "status")}>
          <span
            aria-hidden
            className="h-2.5 w-2.5 shrink-0 rounded-[3px]"
            style={{ background: troubled(repo) ? "var(--cf-danger)" : repo.project.color || "var(--cf-text-faint)" }}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{repo.project.name}</span>
            <span className="flex min-w-0 items-center gap-1 text-[11.5px] text-[var(--cf-text-muted)]">
              {repo.branch && (
                <>
                  <GitBranch size={11} className="shrink-0" />
                  <span className="truncate font-mono text-[11px]">{repo.branch}</span>
                </>
              )}
              {repo.openedAt > 0 && (
                <span className="shrink-0 text-[var(--cf-text-faint)]">
                  {repo.branch ? "· " : ""}
                  {ago(Math.max(0, Math.round((Date.now() - repo.openedAt) / 1000)), locale)}
                </span>
              )}
            </span>
          </span>
          {repo.verdict && VerdictIcon && (
            <span className={chipClass(VERDICT_TONE[repo.verdict])}>
              <VerdictIcon size={11} />
              {t(VERDICT_LABEL[repo.verdict])}
              {repo.blocking > 0 && <span className="font-mono">{repo.blocking}</span>}
            </span>
          )}
        </button>
      </Tooltip>
      {repo.pipeline && (
        <Tooltip label={[t("quality.ws.openPipelines"), repo.pipeline.name, repo.pipeline.branch].filter(Boolean).join(" · ")}>
          <button type="button" className={chipClass(PIPELINE_TONE[repo.pipeline.status], "cursor-pointer")} onClick={() => onOpen(repo, "pipelines")}>
            <Workflow size={11} />
            {t(PIPELINE_LABEL[repo.pipeline.status])}
          </button>
        </Tooltip>
      )}
    </li>
  );
}
