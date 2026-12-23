import { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Copy, House, ListChecks, MoreHorizontal, Pencil, Plus, ScanSearch, Search, Trash2, X, type LucideIcon } from "lucide-react";
import { ActivePill } from "../common/ActivePill";
import { buttonClass, iconButtonClass } from "../common/Button";
import type { PanelFold } from "../common/CollapsedPanelBar";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import { fieldClass, segItemClass, segTrackClass } from "../common/recipes";
import { ThinkingOrb } from "../common/ThinkingOrb";
import { CARD } from "../api/panelChrome";
import { relativeTime } from "../api/settingsChrome";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { riseDelay } from "../../lib/rise";
import type { TranslationKey } from "../../lib/i18n/translations";
import { useDocsStore } from "../../state/docsStore";
import { useT } from "../../state/languageStore";
import { useStoriesStore } from "../../state/storiesStore";
import { useUiStore, useViewShown, type StoriesFilter } from "../../state/uiStore";
import { useWorkItemReviewStore } from "../../state/workItemReviewStore";
import { LoadFailed } from "./shared/LoadFailed";
import type { SpecRow } from "./shared/specRow";
import { openRow } from "./specOpen";

export const KIND_ICON: Record<SpecRow["kind"], LucideIcon> = { batch: ListChecks, review: ScanSearch, doc: BookOpen };

export const SPEC_FILTERS: { id: StoriesFilter; labelKey: TranslationKey; kind?: SpecRow["kind"] }[] = [
  { id: "all", labelKey: "spec.filterAll" },
  { id: "batches", labelKey: "stories.tabBatches", kind: "batch" },
  { id: "review", labelKey: "stories.tabReview", kind: "review" },
  { id: "wiki", labelKey: "stories.tabWiki", kind: "doc" },
];

/** What each kind of row could not read, and how to ask again. */
export function useSpecLoad(): { loading: boolean; error: string; retry: () => Promise<unknown> } {
  const sets = useStoriesStore((s) => s.loadError);
  const docs = useDocsStore((s) => s.loadError);
  const reviews = useWorkItemReviewStore((s) => s.historyError);
  const loadingSets = useStoriesStore((s) => s.loading);
  const loadingDocs = useDocsStore((s) => s.loading);
  return {
    loading: loadingSets || loadingDocs,
    error: sets || docs || reviews,
    retry: () =>
      Promise.all([
        sets ? useStoriesStore.getState().reload() : null,
        docs ? useDocsStore.getState().reload() : null,
        reviews ? useWorkItemReviewStore.getState().loadHistory() : null,
      ]),
  };
}

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Everything the workspace has here in one list, newest first: the sets, the reviews and the
 *  documents, each saying where it is. */
export function SpecList({
  panel,
  rows,
  openKey,
  home,
  onHome,
  onNew,
}: {
  panel: PanelFold["panelProps"];
  rows: SpecRow[];
  /** `kind:id` of what is open. */
  openKey: string;
  home: boolean;
  onHome: () => void;
  onNew: (x: number, y: number) => void;
}) {
  const t = useT();
  const filter = useUiStore((s) => s.storiesFilter);
  const setFilter = useUiStore((s) => s.setStoriesFilter);
  const load = useSpecLoad();
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; row: SpecRow } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);

  useShortcutHandlers(
    {
      "stories.find": () => {
        if (!field.current) return false;
        field.current.focus();
        field.current.select();
      },
    },
    { root: field },
  );

  // The menu is drawn on the body, and this view is hidden rather than unmounted.
  const onScreen = useViewShown("stories");
  useEffect(() => {
    if (!onScreen) setMenu(null);
  }, [onScreen]);

  const shown = useMemo(() => {
    const kind = SPEC_FILTERS.find((one) => one.id === filter)?.kind;
    const needle = plain(query.trim());
    return rows.filter((row) => (!kind || row.kind === kind) && (!needle || plain(`${row.ref ?? ""} ${row.title}`).includes(needle)));
  }, [rows, filter, query]);

  const actions = (row: SpecRow): MenuItem[] => {
    const remove: MenuItem = {
      label: t("spec.delete"),
      icon: Trash2,
      danger: true,
      separated: row.kind !== "review",
      onClick: () => {
        if (row.kind === "batch") void useStoriesStore.getState().remove(row.id);
        else if (row.kind === "doc") void useDocsStore.getState().remove(row.id);
        else void useWorkItemReviewStore.getState().removeSession(row.id);
      },
    };
    if (row.kind === "review") return [remove];
    return [
      { label: t("stories.rename"), icon: Pencil, onClick: () => setRenaming(row.id) },
      ...(row.kind === "batch"
        ? [{ label: t("stories.duplicateSet"), icon: Copy, disabled: row.tone === "running", onClick: () => void useStoriesStore.getState().duplicate(row.id) }]
        : []),
      remove,
    ];
  };

  const rename = (row: SpecRow, title: string) => {
    setRenaming(null);
    if (!title.trim() || title.trim() === row.title) return;
    if (row.kind === "batch") void useStoriesStore.getState().rename(row.id, title.trim());
    else useDocsStore.getState().rename(row.id, title.trim());
  };

  return (
    <div data-tour="stories-list" {...panel} className={`flex h-full min-h-0 shrink-0 flex-col overflow-hidden ${CARD}`}>
      <div className="flex shrink-0 items-center gap-1 px-2.5 pb-1.5 pt-2.5">
        <button
          type="button"
          onClick={onHome}
          aria-current={home ? "page" : undefined}
          title={t("spec.home")}
          aria-label={t("spec.home")}
          className={iconButtonClass({ size: "sm", active: home })}
        >
          <House size={14} />
        </button>
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-[var(--cf-text)]">{t("tabbar.stories")}</span>
        <button
          type="button"
          aria-haspopup="menu"
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            onNew(box.left, box.bottom + 4);
          }}
          className={buttonClass({ variant: "primary", size: "sm" })}
        >
          <Plus size={13} />
          {t("spec.new")}
        </button>
      </div>
      <div className="relative shrink-0 px-2.5 pb-2">
        <Search size={12} className="pointer-events-none absolute left-[18px] top-[14px] -translate-y-1/2 text-[var(--cf-text-muted)]" />
        <input
          ref={field}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && query) {
              e.stopPropagation();
              setQuery("");
            }
          }}
          placeholder={t("spec.search")}
          aria-label={t("spec.search")}
          className={fieldClass({ size: "sm", className: "w-full pl-6 pr-6" })}
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery("")}
            title={t("api.clearSearch")}
            aria-label={t("api.clearSearch")}
            className="absolute right-4 top-[14px] -translate-y-1/2 text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
          >
            <X size={12} />
          </button>
        )}
      </div>
      <div className="shrink-0 px-2.5 pb-2">
        <div data-tour="stories-modes" role="group" aria-label={t("spec.filter")} className={segTrackClass({ full: true })}>
          {SPEC_FILTERS.map(({ id, labelKey }) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)} className={segItemClass(filter === id, { full: true, size: "sm", className: "px-1!" })}>
              {filter === id && <ActivePill layoutId="cf-stories-filter-pill" variant="raised" />}
              <span className="relative truncate">{t(labelKey)}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-1.5 pb-2">
        {load.error && <LoadFailed title={t("spec.listFailed")} detail={load.error} onRetry={load.retry} />}
        {shown.map((row, at) =>
          renaming === row.id ? (
            <RenameRow key={row.id} icon={KIND_ICON[row.kind]} value={row.title} onDone={(title) => rename(row, title)} />
          ) : (
            <Row
              key={`${row.kind}:${row.id}`}
              row={row}
              at={at}
              selected={openKey === `${row.kind}:${row.id}`}
              onMenu={(x, y) => setMenu({ x, y, row })}
            />
          ),
        )}
        {shown.length === 0 && !load.loading && !load.error && (
          <div className="flex flex-col items-center gap-2 px-3 py-8 text-center text-[12px] leading-snug text-[var(--cf-text-muted)]">
            {query.trim() ? t("spec.nothingFor", { text: query.trim() }) : t("spec.nothingYet")}
            {(query.trim() || filter !== "all") && (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setFilter("all");
                }}
                className={buttonClass({ variant: "secondary", size: "sm" })}
              >
                {t("spec.clear")}
              </button>
            )}
          </div>
        )}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={actions(menu.row)} onClose={() => setMenu(null)} />}
    </div>
  );
}

const TONE: Record<NonNullable<SpecRow["tone"]>, string> = {
  due: "text-[var(--cf-warning)]",
  error: "text-[var(--cf-danger)]",
  running: "text-[var(--cf-accent)]",
};

function Row({ row, at, selected, onMenu }: { row: SpecRow; at: number; selected: boolean; onMenu: (x: number, y: number) => void }) {
  const t = useT();
  const Icon = KIND_ICON[row.kind];
  const when = relativeTime(row.when, { now: t("ai.justNow"), minutes: t("ai.minutesAgo"), hours: t("ai.hoursAgo"), days: t("ai.daysAgo") });
  return (
    <div
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onMenu(e.clientX, e.clientY);
      }}
      style={riseDelay(at)}
      className={`cf-rise group relative flex w-full items-stretch rounded-md ${selected ? "bg-[var(--cf-accent-soft)]" : "hover:bg-[var(--cf-hover)]"}`}
    >
      <button
        type="button"
        onClick={() => openRow(row)}
        aria-current={selected ? "page" : undefined}
        title={row.ref ? `${row.ref} ${row.title}` : row.title}
        className="flex min-w-0 flex-1 items-start gap-2 rounded-md py-1.5 pl-2 text-left"
      >
        <span className="mt-[3px] flex h-3.5 w-3.5 shrink-0 items-center justify-center">
          {row.tone === "running" ? <ThinkingOrb size="sm" /> : <Icon size={14} className="text-[var(--cf-text-muted)]" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] text-[var(--cf-text)]">
            {row.ref && <span className="mr-1 font-mono text-[11.5px] text-[var(--cf-text-muted)]">{row.ref}</span>}
            {row.title}
          </span>
          <span className="flex min-w-0 gap-2 text-[11.5px] text-[var(--cf-text-muted)]">
            <span className={`min-w-0 flex-1 truncate ${row.tone ? TONE[row.tone] : ""}`}>{row.state}</span>
            <time dateTime={row.when} className="shrink-0">{when}</time>
          </span>
        </span>
      </button>
      <button
        type="button"
        aria-haspopup="menu"
        aria-label={t("api.moreActions")}
        title={t("api.moreActions")}
        onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          onMenu(box.right - 4, box.bottom + 2);
        }}
        className="flex w-6 shrink-0 items-center justify-center rounded-r-md text-[var(--cf-text-muted)] opacity-0 hover:text-[var(--cf-text)] focus-visible:opacity-100 group-hover:opacity-100"
      >
        <MoreHorizontal size={14} />
      </button>
    </div>
  );
}

function RenameRow({ icon: Icon, value, onDone }: { icon: LucideIcon; value: string; onDone: (title: string) => void }) {
  const t = useT();
  const [draft, setDraft] = useState(value);
  // Enter and Escape take the field away, and that is a blur too.
  const over = useRef(false);
  const finish = (title: string) => {
    if (over.current) return;
    over.current = true;
    onDone(title);
  };
  return (
    <div className="flex w-full items-center gap-2 rounded-md py-1.5 pl-2 pr-1">
      <Icon size={14} className="shrink-0 text-[var(--cf-text-muted)]" />
      <input
        autoFocus
        aria-label={t("stories.rename")}
        value={draft}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => finish(draft)}
        onKeyDown={(e) => {
          if (e.key === "Enter") finish(draft);
          if (e.key === "Escape") {
            e.stopPropagation();
            finish(value);
          }
        }}
        className={fieldClass({ size: "sm", className: "min-w-0 flex-1" })}
      />
    </div>
  );
}
