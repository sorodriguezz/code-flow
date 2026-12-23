import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  BookOpen,
  CircleAlert,
  CloudDownload,
  ExternalLink,
  ListChecks,
  Loader2,
  MoreHorizontal,
  RefreshCw,
  Square,
  Trash2,
  Undo2,
  UploadCloud,
  X,
} from "lucide-react";
import { AiGlyph } from "../../common/AiGlyph";
import { buttonClass, iconButtonClass } from "../../common/Button";
import { ContextMenu, type MenuItem } from "../../common/ContextMenu";
import { EmptyState } from "../../common/EmptyState";
import { MarkdownEditor } from "../../common/MarkdownEditor";
import { ThinkingOrb } from "../../common/ThinkingOrb";
import { openExternalUrl } from "../../../lib/tauri/commands";
import { useShortcutHandlers } from "../../../lib/shortcutHandlers";
import { docSaveState, useDocsStore } from "../../../state/docsStore";
import { useT } from "../../../state/languageStore";
import { pushErrorToast } from "../../../state/toastStore";
import type { DocPage } from "../../../types/domain";
import { DocAiPanel } from "../DocAiPanel";
import { SaveStatus } from "../shared/SaveStatus";
import { useWikiPageDetail } from "./wikiFacts";
import { SCOPE_ICON } from "./wikiParts";
import { WikiPagePicker } from "./WikiPagePicker";

const docs = useDocsStore.getState;

/** What a document hands over to be turned into stories. */
export interface DocSeed {
  title: string;
  text: string;
  ref: string;
}

/** The open document: written by hand or by reading the code, saved as it is typed, published to a
 *  page of a wiki. */
export function WikiDetail({ onBack, onCreateStories }: { onBack?: () => void; onCreateStories: (seed: DocSeed) => void }) {
  const t = useT();
  const page = useDocsStore((s) => s.pages.find((p) => p.id === s.selectedId) ?? null);

  // Leaving this screen in any way writes what is still on its way: the timer belongs to the store
  // and would get there too, but not if the window closes first.
  useEffect(() => () => void docs().save({ quiet: true }), []);

  if (!page) return <EmptyState icon={BookOpen} title={t("docs.selectTitle")} subtitle={t("docs.selectHint")} />;
  // Keyed: the open menu, the AI window and the title being typed are all about one document.
  return <OpenDocument key={page.id} page={page} onBack={onBack} onCreateStories={onCreateStories} />;
}

function OpenDocument({
  page,
  onBack,
  onCreateStories,
}: {
  page: DocPage;
  onBack?: () => void;
  onCreateStories: (seed: DocSeed) => void;
}) {
  const t = useT();
  const draft = useDocsStore((s) => s.draft);
  const run = useDocsStore((s) => s.runByDoc[page.id]);
  const save = useDocsStore(docSaveState);
  const publishing = useDocsStore((s) => s.publishing);
  const replaced = useDocsStore((s) => page.id in s.previousByDoc);

  const [aiOpen, setAiOpen] = useState(false);
  const [picking, setPicking] = useState<"choose" | "publish" | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  const body = draft ?? page.content;
  // The row's own status counts too: a run from before a reload has no entry here, and the text
  // should still not be typed into while the backend believes it is being written.
  const generating = Boolean(run) || page.status === "generating";
  const reading = t(page.scope === "repo" ? "docs.readingRepo" : "docs.readingRepos");
  const changed = page.wiki_state === "current" && draft !== null && draft !== page.content;
  const wikiState = changed ? "behind" : page.wiki_state;

  /** Whether the run going now was started from the window — which then closes when it lands, as the
   *  document under it is the answer. */
  const startedHere = useRef(false);
  useEffect(() => {
    if (run || !startedHere.current) return;
    startedHere.current = false;
    if (docs().pages.find((p) => p.id === page.id)?.status !== "error") setAiOpen(false);
  }, [run, page.id]);

  const root = useRef<HTMLDivElement>(null);
  useShortcutHandlers(
    {
      // Taken even with nothing to save, so it never falls through to the Editor's own save.
      "stories.save": () => void docs().save(),
      "stories.ai": () => setAiOpen((was) => !was),
    },
    { root },
  );

  const hasTarget = Boolean(page.ado_org && page.ado_project && page.wiki_id && page.page_path.startsWith("/"));
  const { detail } = useWikiPageDetail(page.ado_org, page.ado_project, page.wiki_id, hasTarget ? page.page_path : "", page.published_at);
  const publish = () => {
    if (hasTarget) void docs().publish({ id: page.id });
    else setPicking("publish");
  };

  const pageUrl = page.published_url || detail?.url || "";
  const items: MenuItem[] = [
    {
      label: t("docs.openInWiki"),
      icon: ExternalLink,
      disabled: !pageUrl,
      onClick: () => void openExternalUrl(pageUrl).catch((e: unknown) => pushErrorToast(String(e))),
    },
    {
      label: t("wiki.bringFromWiki"),
      icon: CloudDownload,
      disabled: !hasTarget || generating,
      onClick: () => void docs().reloadFromWiki(page.id),
    },
    { label: t("docs.delete"), icon: Trash2, danger: true, separated: true, onClick: () => void docs().remove(page.id) },
  ];

  const aiPanel = aiOpen && (
    <DocAiPanel
      page={page}
      body={body}
      onStarted={() => {
        startedHere.current = true;
      }}
      onClose={() => setAiOpen(false)}
    />
  );
  const ScopeIcon = SCOPE_ICON[page.scope] ?? BookOpen;

  return (
    <div ref={root} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <header className="flex shrink-0 flex-wrap items-center gap-2 px-3 pb-1 pt-2">
        <span className="flex min-w-40 flex-1 items-center gap-2">
          {onBack && (
            <button type="button" onClick={onBack} aria-label={t("wiki.back")} title={t("wiki.back")} className={iconButtonClass({ size: "sm" })}>
              <ArrowLeft size={15} />
            </button>
          )}
          <span title={t(page.scope === "repo" ? "docs.scopeRepo" : "docs.scopeWorkspace")} className="shrink-0 text-[var(--cf-text-muted)]">
            <ScopeIcon size={14} />
          </span>
          <TitleField page={page} />
        </span>
        {page.model && (
          <span className="hidden max-w-40 shrink-0 truncate font-mono text-[10.5px] text-[var(--cf-text-muted)] fit-lg:inline">{page.model}</span>
        )}
        <SaveStatus state={save} onRetry={() => void docs().save()} />
        <span className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setAiOpen((was) => !was)}
            aria-pressed={aiOpen}
            title={generating ? t("docs.aiButtonRunning") : undefined}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {generating ? <ThinkingOrb size="sm" /> : <AiGlyph size={12} still={aiOpen} />}
            {t("wiki.write")}
          </button>
          <button
            type="button"
            disabled={generating || !body.trim()}
            onClick={() => onCreateStories({ title: page.title, text: body, ref: page.page_path || page.title })}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            <ListChecks size={13} />
            {t("wiki.createStories")}
          </button>
          <button
            type="button"
            disabled={generating || publishing || !body.trim()}
            onClick={publish}
            className={buttonClass({ variant: "primary", size: "sm" })}
          >
            {publishing ? <Loader2 size={13} className="animate-spin" /> : <UploadCloud size={13} />}
            {t(publishing ? "docs.publishing" : wikiState ? "wiki.publishChanges" : "wiki.publish")}
          </button>
          <button
            type="button"
            aria-haspopup="menu"
            aria-label={t("api.moreActions")}
            title={t("api.moreActions")}
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              setMenu({ x: box.right - 4, y: box.bottom + 4 });
            }}
            className={iconButtonClass({ size: "sm" })}
          >
            <MoreHorizontal size={15} />
          </button>
        </span>
      </header>

      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-[var(--cf-border)] px-3 pb-2 text-[11.5px] text-[var(--cf-text-muted)]">
        <span className="shrink-0">{t("wiki.publishesTo")}</span>
        <button
          type="button"
          onClick={() => setPicking("choose")}
          title={hasTarget ? `${page.wiki_name} ${page.page_path}` : undefined}
          className={buttonClass({ variant: "secondary", size: "sm", className: "min-w-0 max-w-full" })}
        >
          <BookOpen size={12} className="shrink-0" />
          <span className="min-w-0 truncate">{hasTarget ? page.page_path.replace(/^\//, "").split("/").join(" / ") : t("wiki.choosePage")}</span>
        </button>
        <span className={`shrink-0 ${wikiState === "behind" ? "text-[var(--cf-warning)]" : ""}`}>
          {t(wikiState === "behind" ? "wiki.isBehind" : wikiState === "current" ? "wiki.isCurrent" : "wiki.isNever")}
        </span>
        {detail && (detail.modified_by || detail.modified_at) && (
          <span className="hidden min-w-0 truncate fit-md:inline">
            {t("docs.pageModified", {
              who: detail.modified_by || "—",
              when: detail.modified_at ? new Date(detail.modified_at).toLocaleString() : "—",
            })}
          </span>
        )}
      </div>

      {page.status === "error" && page.last_error && !generating && (
        <p role="alert" className="flex shrink-0 items-start gap-1.5 border-b border-[var(--cf-border)] bg-[color-mix(in_oklab,var(--cf-danger)_7%,transparent)] px-3 py-1.5 text-[11.5px] leading-snug text-[var(--cf-danger)]">
          <CircleAlert size={12} className="mt-[2px] shrink-0" />
          <span className="min-w-0 break-words">{page.last_error}</span>
        </p>
      )}
      {generating && page.content.trim() !== "" && (
        <Note>
          <ThinkingOrb size="sm" />
          <span role="status" className="min-w-40 flex-1">
            {reading} {t("wiki.kept")}
          </span>
          {run && <StopButton onStop={() => void docs().stop(page.id)} />}
        </Note>
      )}
      {replaced && !generating && (
        <Note>
          <RefreshCw size={12} className="shrink-0" />
          <span role="status" className="min-w-40 flex-1">
            {t("wiki.replaced")}
          </span>
          <button type="button" onClick={() => void docs().restorePrevious(page.id)} className={buttonClass({ variant: "secondary", size: "sm" })}>
            <Undo2 size={12} />
            {t("wiki.restoreMine")}
          </button>
          <button
            type="button"
            onClick={() => docs().dismissPrevious(page.id)}
            aria-label={t("wiki.keepNew")}
            title={t("wiki.keepNew")}
            className={iconButtonClass({ size: "sm" })}
          >
            <X size={13} />
          </button>
        </Note>
      )}

      <div className="relative min-h-0 flex-1 overflow-hidden p-3">
        {generating && !page.content.trim() ? (
          <>
            <div className="flex h-full flex-col items-center justify-center gap-2">
              <ThinkingOrb size="lg" />
              <p className="text-[12px] text-[var(--cf-text-muted)]">{reading}</p>
              {run && <StopButton onStop={() => void docs().stop(page.id)} />}
            </div>
            {aiPanel}
          </>
        ) : (
          <MarkdownEditor
            value={body}
            onChange={(next) => docs().editDraft(next)}
            placeholder={t("docs.contentPlaceholder")}
            ariaLabel={t("docs.contentPlaceholder")}
            readOnly={generating}
            historyKey={page.id}
            overlay={aiPanel}
          />
        )}
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
      {picking && <WikiPagePicker page={page} thenPublish={picking === "publish"} onClose={() => setPicking(null)} />}
    </div>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--cf-border)] bg-[var(--cf-accent-soft)] px-3 py-1.5 text-[11.5px] text-[var(--cf-text)]">
      {children}
    </div>
  );
}

function StopButton({ onStop }: { onStop: () => void }) {
  const t = useT();
  return (
    <button type="button" onClick={onStop} title={t("docs.stopHint")} className={buttonClass({ variant: "secondary", size: "sm" })}>
      <Square size={11} />
      {t("docs.stop")}
    </button>
  );
}

/** The title, typed here and written when the typing stops. Left blank, the one it had comes back. */
function TitleField({ page }: { page: DocPage }) {
  const t = useT();
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <input
      value={typed ?? page.title}
      onChange={(e) => {
        setTyped(e.target.value);
        docs().rename(page.id, e.target.value);
      }}
      onBlur={() => setTyped(null)}
      aria-label={t("docs.titlePlaceholder")}
      placeholder={t("docs.titlePlaceholder")}
      className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1 py-0.5 text-[14px] font-semibold leading-tight text-[var(--cf-text)] outline-none hover:border-[var(--cf-field-border)] focus:border-[var(--cf-accent)] focus:bg-[var(--cf-field)]"
    />
  );
}
