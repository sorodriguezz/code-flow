import { useEffect, useRef, useState } from "react";
import { Check, CircleAlert, CloudDownload, FileText, Loader2 } from "lucide-react";
import { ApiModal, GhostButton, PrimaryButton } from "../../api/ApiModal";
import { Select } from "../../common/Select";
import { useDocsStore } from "../../../state/docsStore";
import { useT } from "../../../state/languageStore";
import { useActiveProjects, useWorkspaceStore } from "../../../state/workspaceStore";
import { LoadFailed } from "../shared/LoadFailed";
import { ConnectAzure } from "./ConnectAzure";
import { similarPaths, useWikiPageDetail, WikiPageFacts } from "./wikiFacts";
import { FIELD } from "./wikiParts";
import { wikiPathFrom } from "./wikiPaths";
import { parentOf, useFilteredPages, useWikiPages, useWikiTargets } from "./wikiSource";

/**
 * Bringing a page that already exists in the wiki in, by its exact path.
 *
 * The other direction of this screen, and the one a team with a wiki already written starts from:
 * paste the path, see who wrote it and when it last moved, and it opens here as a document — to
 * edit by hand, or to hand to the model and have rewritten. It keeps pointing at where it came
 * from, so publishing later goes back over the same page rather than making a second copy of it.
 *
 * The repository is optional and only decides what a later *regeneration* reads: a page about one
 * checkout can be rewritten from that checkout, and one about none of them stays a workspace
 * document. Getting it wrong costs nothing today — it is a question the Generate button asks again.
 */
export function ImportWikiModal({ onClose, onImported }: { onClose: () => void; onImported?: (id: string) => void }) {
  const t = useT();
  const repos = useActiveProjects();
  const activeProjectId = useWorkspaceStore((s) => s.activeProjectId);

  const [org, setOrg] = useState("");
  const [project, setProject] = useState("");
  const [wikiId, setWikiId] = useState("");
  const [path, setPath] = useState("");
  const [title, setTitle] = useState("");
  const [projectId, setProjectId] = useState(activeProjectId ?? "");
  const [importing, setImporting] = useState(false);
  const [failure, setFailure] = useState("");

  const { orgs, projects, wikis, loading: targetsLoading, error: targetsError, retry } = useWikiTargets(org, project);
  const wikiName = wikis.find((w) => w.id === wikiId)?.name ?? "";
  const { detail, loading, error } = useWikiPageDetail(org, project, wikiId, path);

  // One organisation is the common case, and making somebody choose from a list of one is a step
  // that only exists to be got through. The same for a project's only wiki.
  useEffect(() => {
    if (!org && orgs.length === 1) setOrg(orgs[0]);
  }, [org, orgs]);
  useEffect(() => {
    if (!wikiId && wikis.length === 1) setWikiId(wikis[0].id);
  }, [wikiId, wikis]);

  // The wiki's pages, listed as soon as a wiki is chosen: the page is picked from what the wiki
  // has rather than typed from memory and 404'd on a dash (user ask, 2026-11-23). The field above
  // the list filters it, and a pasted URL still lands on its page.
  const listing = useWikiPages(org, project, wikiId);
  const candidates = error ? similarPaths(listing.pages, path) : [];
  // The whole tree again once a page is picked: its path in the field is an answer, not a search.
  const visible = useFilteredPages(listing.pages, listing.pages.some((page) => page.path === path) ? "" : path);
  const pickedRow = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    pickedRow.current?.scrollIntoView({ block: "nearest" });
  }, [path, listing.pages]);

  const ready = Boolean(detail && detail.content.trim() && !importing);

  const run = async () => {
    if (!detail) return;
    setImporting(true);
    setFailure("");
    try {
      const id = await useDocsStore.getState().importFromWiki({
        scope: projectId ? "repo" : "workspace",
        projectId: projectId || undefined,
        org,
        project,
        wikiId,
        wikiName,
        path: detail.path,
        title: title.trim() || undefined,
      });
      onImported?.(id);
      onClose();
    } catch (e: unknown) {
      setFailure(String(e));
    } finally {
      setImporting(false);
    }
  };

  return (
    <ApiModal
      icon={CloudDownload}
      title={t("docs.import")}
      subtitle={t("docs.importSubtitle")}
      // Room for the page list's deeper titles; still no wider than the window allows.
      width="max-w-[min(720px,92vw)]"
      busy={importing}
      dismissOnBackdrop={false}
      onClose={onClose}
      footer={
        <span className="ml-auto flex items-center gap-2">
          <GhostButton onClick={onClose} disabled={importing}>
            {t("common.cancel")}
          </GhostButton>
          <PrimaryButton onClick={() => void run()} disabled={!ready}>
            {importing ? t("docs.importing") : t("docs.importAction")}
          </PrimaryButton>
        </span>
      }
    >
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {targetsError && <LoadFailed title={t("wiki.targetsFailed")} detail={targetsError} onRetry={retry} />}
        {orgs.length === 0 ? (
          !targetsLoading && !targetsError && <ConnectAzure />
        ) : (
          <>
            <div className="grid grid-cols-1 gap-2 fit-sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-[var(--cf-text-muted)]">{t("docs.org")}</span>
                <Select
                  size="field"
                  value={org}
                  placeholder={t("huReview.orgPlaceholder")}
                  ariaLabel={t("docs.org")}
                  onChange={(next) => {
                    setOrg(next);
                    setProject("");
                    setWikiId("");
                  }}
                  options={orgs.map((o) => ({ value: o, label: o }))}
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-[var(--cf-text-muted)]">{t("docs.project")}</span>
                <Select
                  size="field"
                  value={project}
                  placeholder={t("docs.project")}
                  ariaLabel={t("docs.project")}
                  onChange={(next) => {
                    setProject(next);
                    setWikiId("");
                  }}
                  options={projects.map((p) => ({ value: p.name, label: p.name }))}
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--cf-text-muted)]">{t("docs.wiki")}</span>
              <Select
                size="field"
                value={wikiId}
                placeholder={t("docs.wiki")}
                ariaLabel={t("docs.wiki")}
                onChange={setWikiId}
                options={wikis.map((w) => ({ value: w.id, label: w.name }))}
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--cf-text-muted)]">{t("docs.pagePath")}</span>
              <input
                autoFocus
                value={path}
                onChange={(e) => setPath(wikiPathFrom(e.target.value))}
                placeholder={t("docs.importPathPlaceholder")}
                aria-label={t("docs.pagePath")}
                className={`${FIELD} font-mono`}
              />
              <span className="block text-[10.5px] leading-snug text-[var(--cf-text-muted)]">
                {t("docs.importPathHint")}
              </span>
            </label>

            {wikiId && (
              <div
                role="listbox"
                aria-label={t("docs.importPages")}
                className="max-h-64 overflow-y-auto rounded-md border border-[var(--cf-border)] p-1"
              >
                {listing.loading ? (
                  <p className="flex items-center justify-center gap-1.5 px-2 py-4 text-[12px] text-[var(--cf-text-muted)]">
                    <Loader2 size={12} className="animate-spin" />
                    {t("stories.loadingPages")}
                  </p>
                ) : listing.error ? (
                  <LoadFailed title={t("wiki.pagesFailed")} detail={listing.error} onRetry={listing.retry} />
                ) : visible.rows.length === 0 ? (
                  <p className="px-2 py-4 text-center text-[12px] text-[var(--cf-text-muted)]">
                    {visible.filtering ? t("docs.importNoMatch") : t("stories.noPages")}
                  </p>
                ) : (
                  visible.rows.map((page) => {
                    const picked = page.path === path;
                    return (
                      <button
                        key={page.path}
                        ref={picked ? pickedRow : undefined}
                        type="button"
                        role="option"
                        aria-selected={picked}
                        onClick={() => setPath(page.path)}
                        title={page.path}
                        // A tree while browsing; flat with each page's folder beside it while
                        // filtering, where the indentation would no longer say what it is under.
                        style={{ paddingLeft: visible.filtering ? 8 : 8 + page.depth * 14 }}
                        className={`flex h-7 w-full items-center gap-2 rounded pr-2 text-left transition-colors duration-100 ${
                          picked
                            ? "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]"
                            : "text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
                        }`}
                      >
                        <FileText size={12} className={`shrink-0 ${picked ? "" : "text-[var(--cf-text-muted)]"}`} />
                        <span className="min-w-0 shrink-0 truncate text-[12px]">{page.title}</span>
                        {visible.filtering && (
                          <span className="min-w-0 truncate font-mono text-[10.5px] text-[var(--cf-text-faint)]">
                            {parentOf(page.path)}
                          </span>
                        )}
                        {picked && <Check size={12} className="ml-auto shrink-0" />}
                      </button>
                    );
                  })
                )}
              </div>
            )}

            {error ? (
              <div className="space-y-1.5">
                <p className="flex items-start gap-1.5 rounded-md border border-[color-mix(in_oklab,var(--cf-danger)_35%,transparent)] px-2 py-1.5 text-[11px] leading-snug text-[var(--cf-danger)]">
                  <CircleAlert size={11} className="mt-[2px] shrink-0" />
                  <span className="min-w-0 break-words">{error}</span>
                </p>
                {/* The path the wiki itself spells, one click away — see `useWikiPathCandidates`
                    for why a 404 here is usually a dash that was meant to be a space. */}
                {candidates.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-[10.5px] leading-snug text-[var(--cf-text-muted)]">
                      {t("docs.importDidYouMean")}
                    </p>
                    {candidates.map((candidate) => (
                      <button
                        key={candidate}
                        onClick={() => setPath(candidate)}
                        title={candidate}
                        className="block w-full truncate rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] px-2 py-1 text-left font-mono text-[11px] text-[var(--cf-accent)] transition-colors hover:border-[var(--cf-accent)]"
                      >
                        {candidate}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <WikiPageFacts detail={detail} loading={loading} />
            )}

            {detail && (
              <>
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-[var(--cf-text-muted)]">
                    {t("docs.titlePlaceholder")}
                  </span>
                  <input
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder={detail.title}
                    aria-label={t("docs.titlePlaceholder")}
                    className={FIELD}
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-[var(--cf-text-muted)]">{t("docs.importAbout")}</span>
                  <Select
                    size="field"
                    value={projectId}
                    placeholder={t("docs.importAboutNone")}
                    ariaLabel={t("docs.importAbout")}
                    onChange={setProjectId}
                    options={[
                      { value: "", label: t("docs.importAboutNone") },
                      ...repos.map((r) => ({ value: r.id, label: r.name })),
                    ]}
                  />
                  <span className="block text-[10.5px] leading-snug text-[var(--cf-text-muted)]">
                    {t("docs.importAboutHint")}
                  </span>
                </label>
              </>
            )}

            {failure && (
              <p className="flex items-start gap-1.5 text-[11px] leading-snug text-[var(--cf-danger)]">
                <CircleAlert size={11} className="mt-[2px] shrink-0" />
                <span className="min-w-0 break-words">{failure}</span>
              </p>
            )}
          </>
        )}
      </div>
    </ApiModal>
  );
}
