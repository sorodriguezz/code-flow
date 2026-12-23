import { useEffect, useState } from "react";
import { BookOpen, FileText, Loader2, Plus, Search } from "lucide-react";
import { ApiModal, GhostButton } from "../../api/ApiModal";
import { buttonClass } from "../../common/Button";
import { Select } from "../../common/Select";
import { adoWikiPageDetail } from "../../../lib/tauri/commands";
import { useDocsStore } from "../../../state/docsStore";
import { useT } from "../../../state/languageStore";
import type { DocPage } from "../../../types/domain";
import { LoadFailed } from "../shared/LoadFailed";
import { ConnectAzure } from "./ConnectAzure";
import { useWikiPageDetail, WikiPageFacts } from "./wikiFacts";
import { FIELD } from "./wikiParts";
import { wikiPathFrom, wikiPathKey } from "./wikiPaths";
import { parentOf, useFilteredPages, useWikiPages, useWikiTargets } from "./wikiSource";

/** A page's path inside a folder. A slash in the title would be read as one more folder. */
export function pathInside(folder: string, title: string): string {
  const name = title.trim().replace(/[/\\]+/g, "-");
  return `${folder.replace(/\/+$/, "")}/${name}`;
}

/**
 * Where a document publishes, chosen from the pages the wiki has: over one of them, or inside it.
 *
 * Nothing is stored until a page is chosen. The three lists above it depend on each other, and
 * writing each step down left documents pointing at a project with no wiki when the dialog was
 * closed half way.
 */
export function WikiPagePicker({
  page,
  thenPublish = false,
  onClose,
}: {
  page: DocPage;
  /** Opened by «Publicar» on a document that had nowhere to go: choosing also sends it. */
  thenPublish?: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const [org, setOrg] = useState(page.ado_org);
  const [project, setProject] = useState(page.ado_project);
  const [wikiId, setWikiId] = useState(page.wiki_id);
  const [query, setQuery] = useState("");
  const [typed, setTyped] = useState(page.page_path);
  const [busy, setBusy] = useState("");
  const [failure, setFailure] = useState("");

  const targets = useWikiTargets(org, project);
  const listing = useWikiPages(org, project, wikiId);
  const { rows, filtering } = useFilteredPages(listing.pages, query);
  const current = useWikiPageDetail(page.ado_org, page.ado_project, page.wiki_id, page.page_path);

  // A list of one is not a choice.
  useEffect(() => {
    if (!org && targets.orgs.length === 1) setOrg(targets.orgs[0]);
  }, [org, targets.orgs]);
  useEffect(() => {
    if (!project && targets.projects.length === 1) setProject(targets.projects[0].name);
  }, [project, targets.projects]);
  useEffect(() => {
    if (!wikiId && targets.wikis.length === 1) setWikiId(targets.wikis[0].id);
  }, [wikiId, targets.wikis]);

  const here = page.ado_org === org && page.ado_project === project && page.wiki_id === wikiId;

  const choose = async (path: string) => {
    setBusy(path);
    setFailure("");
    try {
      const existing = listing.pages.find((p) => wikiPathKey(p.path) === wikiPathKey(path));
      const target = existing?.path ?? path;
      // The version being replaced, read now: publishing over it is what was just chosen, and over
      // a later one still asks.
      const seenEtag = existing ? (await adoWikiPageDetail(org, project, wikiId, target)).etag : undefined;
      const wikiName = targets.wikis.find((w) => w.id === wikiId)?.name ?? page.wiki_name;
      const stored = await useDocsStore.getState().setTarget({ id: page.id, org, project, wikiId, wikiName, pagePath: target, seenEtag });
      if (!stored) return;
      onClose();
      if (thenPublish) void useDocsStore.getState().publish({ id: page.id });
    } catch (e: unknown) {
      setFailure(String(e));
    } finally {
      setBusy("");
    }
  };

  const updateLabel = t(thenPublish ? "wiki.publishOver" : "wiki.updateThis");
  const insideLabel = t(thenPublish ? "wiki.publishInside" : "wiki.createInside");
  const typedPath = wikiPathFrom(typed);

  return (
    <ApiModal
      icon={BookOpen}
      title={t("wiki.where")}
      subtitle={t("wiki.whereHint")}
      width="max-w-[min(640px,94vw)]"
      busy={busy !== ""}
      dismissOnBackdrop={false}
      onClose={onClose}
      footer={
        <span className="ml-auto">
          <GhostButton onClick={onClose} disabled={busy !== ""}>
            {t("common.cancel")}
          </GhostButton>
        </span>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3">
        {targets.error && <LoadFailed title={t("wiki.targetsFailed")} detail={targets.error} onRetry={targets.retry} />}
        {targets.orgs.length === 0 ? (
          targets.loading ? (
            <Loader2 size={14} className="mx-auto my-4 animate-spin text-[var(--cf-text-muted)]" />
          ) : (
            !targets.error && <ConnectAzure />
          )
        ) : (
          <>
            <div className="grid grid-cols-1 gap-2 fit-sm:grid-cols-3">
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
                options={targets.orgs.map((o) => ({ value: o, label: o }))}
              />
              <Select
                size="field"
                value={project}
                placeholder={t("docs.project")}
                ariaLabel={t("docs.project")}
                onChange={(next) => {
                  setProject(next);
                  setWikiId("");
                }}
                options={targets.projects.map((p) => ({ value: p.name, label: p.name }))}
              />
              <Select
                size="field"
                value={wikiId}
                placeholder={t("docs.wiki")}
                ariaLabel={t("docs.wiki")}
                onChange={setWikiId}
                options={targets.wikis.map((w) => ({ value: w.id, label: w.name }))}
              />
            </div>

            {wikiId && (
              <>
                <label className="flex items-center gap-2 rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-2 focus-within:border-[var(--cf-accent)]">
                  <Search size={13} className="shrink-0 text-[var(--cf-text-muted)]" />
                  <input
                    autoFocus
                    value={query}
                    onChange={(e) => setQuery(wikiPathFrom(e.target.value))}
                    placeholder={t("wiki.searchPage")}
                    aria-label={t("wiki.searchPage")}
                    className="min-w-0 flex-1 bg-transparent py-1.5 text-[12px] text-[var(--cf-text)] outline-none"
                  />
                </label>

                <div className="max-h-[45vh] min-h-32 overflow-y-auto rounded-md border border-[var(--cf-border)] p-1">
                  {listing.loading ? (
                    <p className="flex items-center justify-center gap-1.5 py-4 text-[12px] text-[var(--cf-text-muted)]">
                      <Loader2 size={12} className="animate-spin" />
                      {t("stories.loadingPages")}
                    </p>
                  ) : listing.error ? (
                    <LoadFailed title={t("wiki.pagesFailed")} detail={listing.error} onRetry={listing.retry} />
                  ) : (
                    <>
                      {!filtering && (
                        <div className="flex min-h-8 items-center gap-2 px-2 text-[12px] text-[var(--cf-text-muted)]">
                          <BookOpen size={12} className="shrink-0" />
                          <span className="min-w-0 flex-1 truncate">{t("wiki.root")}</span>
                          <button
                            type="button"
                            disabled={busy !== ""}
                            onClick={() => void choose(pathInside("", page.title))}
                            className={buttonClass({ variant: "ghost", size: "sm" })}
                          >
                            <Plus size={12} />
                            {insideLabel}
                          </button>
                        </div>
                      )}
                      {rows.map((row) => {
                        const inside = pathInside(row.path, page.title);
                        return (
                          <div
                            key={row.path}
                            title={row.path}
                            style={{ paddingLeft: filtering ? 8 : 8 + row.depth * 16 }}
                            className="flex min-h-8 flex-wrap items-center gap-x-2 rounded py-0.5 pr-1 text-[12px] text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
                          >
                            <FileText size={12} className="shrink-0 text-[var(--cf-text-muted)]" />
                            <span className="min-w-24 flex-1 truncate">
                              {row.title}
                              {filtering && (
                                <span className="ml-2 font-mono text-[10.5px] text-[var(--cf-text-faint)]">{parentOf(row.path)}</span>
                              )}
                            </span>
                            {here && row.path === page.page_path && (
                              <span className="shrink-0 text-[11px] text-[var(--cf-success)]">{t("wiki.current")}</span>
                            )}
                            <span className="ml-auto flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                disabled={busy !== ""}
                                onClick={() => void choose(row.path)}
                                className={buttonClass({ variant: "secondary", size: "sm" })}
                              >
                                {busy === row.path && <Loader2 size={12} className="animate-spin" />}
                                {updateLabel}
                              </button>
                              <button
                                type="button"
                                disabled={busy !== ""}
                                onClick={() => void choose(inside)}
                                title={inside}
                                className={buttonClass({ variant: "ghost", size: "sm" })}
                              >
                                <Plus size={12} />
                                {insideLabel}
                              </button>
                            </span>
                          </div>
                        );
                      })}
                      {rows.length === 0 && filtering && (
                        <p className="py-4 text-center text-[12px] text-[var(--cf-text-muted)]">{t("docs.importNoMatch")}</p>
                      )}
                    </>
                  )}
                </div>

                <form
                  className="space-y-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (typedPath.startsWith("/") && typedPath.length > 1) void choose(typedPath);
                  }}
                >
                  <span className="text-[11px] font-medium text-[var(--cf-text-muted)]">{t("wiki.typePath")}</span>
                  <span className="flex items-center gap-2">
                    <input
                      value={typed}
                      onChange={(e) => setTyped(e.target.value)}
                      placeholder="/Servicios/Checkout API"
                      aria-label={t("docs.pagePath")}
                      className={`${FIELD} min-w-0 flex-1 font-mono`}
                    />
                    <button
                      type="submit"
                      disabled={busy !== "" || !typedPath.startsWith("/") || typedPath.length < 2}
                      className={buttonClass({ variant: "secondary", size: "sm" })}
                    >
                      {t(thenPublish ? "wiki.publishHere" : "wiki.useThis")}
                    </button>
                  </span>
                  <span className="block text-[10.5px] leading-snug text-[var(--cf-text-muted)]">{t("docs.pagePathHint")}</span>
                </form>
              </>
            )}

            {failure && (
              <p role="alert" className="break-words text-[11.5px] leading-snug text-[var(--cf-danger)]">
                {failure}
              </p>
            )}
            {page.page_path && <WikiPageFacts detail={current.detail} loading={current.loading} />}
          </>
        )}
      </div>
    </ApiModal>
  );
}
