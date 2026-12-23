import { useDeferredValue, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  Check,
  Cookie,
  FileDiff,
  Boxes,
  ChevronDown,
  Download,
  FileCode2,
  Folder,
  FolderCode,
  Globe,
  LocateFixed,
  MoreHorizontal,
  Play,
  Plus,
  Search,
  Settings,
  Settings2,
  Share2,
  ShieldAlert,
  Users,
  X,
} from "lucide-react";
import { ActivePill } from "../common/ActivePill";
import { Tooltip } from "../common/Tooltip";
import { Kbd, buttonClass, iconButtonClass } from "../common/Button";
import {
  explorerClass,
  fieldClass,
  rowClass,
  sectionLabelClass,
  segItemClass,
  segTrackClass,
} from "../common/recipes";
import { CollectionTree, MethodBadge } from "./CollectionTree";
import { ContextMenu, type MenuItem} from "../common/ContextMenu";
import { AiWand } from "../common/AiGlyph";
import { EXPORT_FORMATS } from "./ExportModal";
import { HistoryList } from "./HistoryList";
import { useApiStore } from "../../state/apiStore";
import { useApiModalStore } from "../../state/apiModalStore";
import { useApiTreeStore, type ApiSidebarSection } from "../../state/apiTreeStore";
import { useCollabStore } from "../../state/collabStore";
import { useUiStore } from "../../state/uiStore";
import { useLayoutStore } from "../../state/layoutStore";
import { CollapsedPanelBar, PanelSeam, useCollapsiblePanel } from "../common/CollapsedPanelBar";
import { useToastStore } from "../../state/toastStore";
import { useT } from "../../state/languageStore";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { useShortcutChord } from "../../lib/useShortcutHint";
import { searchCollections, type SearchHit, type SearchPlace } from "../../lib/api/collectionSearch";
import type { TranslationKey } from "../../lib/i18n/translations";
import type { ApiCollection, ApiFolder } from "../../types/api";

const WIDTH_MIN = 220;
const WIDTH_MAX = 520;

/** Beyond this the list stops being a list; the query wants narrowing, not more scrolling. */
const MAX_RESULTS = 100;

/** The explorer's icon buttons: 26px targets (they were 20px), named by the app's own tooltip. */
function ToolbarButton({
  onClick,
  title,
  disabled,
  children,
}: {
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  title: string;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Tooltip label={title}>
      <button
        type="button"
        onClick={onClick}
        aria-label={title}
        disabled={disabled}
        className={iconButtonClass({ size: "sm" })}
      >
        {children}
      </button>
    </Tooltip>
  );
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

const FOLDER_PATH_SEPARATOR = " / ";

interface CollectionHits {
  collectionId: string;
  collectionName: string;
  hits: SearchHit[];
}

/** Where a match is, when it is somewhere the result does not show. */
const PLACE_LABEL: Partial<Record<SearchPlace, TranslationKey>> = {
  url: "api.search.inUrl",
  description: "api.search.inDescription",
  headers: "api.search.inHeaders",
  params: "api.search.inParams",
  body: "api.search.inBody",
};

const hitId = (hit: SearchHit): string => (hit.kind === "request" ? hit.request.id : hit.folder.id);

function folderPath(parentId: string | null, folders: ApiFolder[]): string {
  const names: string[] = [];
  const seen = new Set<string>();
  let current = parentId;
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    const folderId = current;
    const folder = folders.find((candidate) => candidate.id === folderId);
    if (!folder) break;
    names.unshift(folder.name);
    current = folder.parent_id;
  }
  return names.join(FOLDER_PATH_SEPARATOR);
}

function groupHits(hits: SearchHit[], collections: ApiCollection[]): CollectionHits[] {
  const groups = new Map<string, CollectionHits>();
  for (const hit of hits) {
    const group = groups.get(hit.collectionId) ?? {
      collectionId: hit.collectionId,
      collectionName: collections.find((collection) => collection.id === hit.collectionId)?.name ?? "",
      hits: [],
    };
    group.hits.push(hit);
    groups.set(hit.collectionId, group);
  }
  return [...groups.values()];
}

/** What the search box asks of the list below it: ↑ ↓ and ⏎ without leaving the field. */
export interface SearchKeys {
  move: (step: 1 | -1) => void;
  open: () => void;
}

function SearchResults({ query, keys }: { query: string; keys: RefObject<SearchKeys | null> }) {
  const t = useT();
  const collections = useApiStore((s) => s.collections);
  const folders = useApiStore((s) => s.folders);
  const requests = useApiStore((s) => s.requests);
  const openRequest = useApiStore((s) => s.openRequest);
  const [resultMenu, setResultMenu] = useState<{ x: number; y: number; hit: SearchHit } | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // The box stays ahead of a large workspace: typing is never held back by the list it filters.
  const settled = useDeferredValue(query);
  const { hits, total } = useMemo(
    () => searchCollections(settled, collections, folders, requests, MAX_RESULTS),
    [requests, folders, collections, settled],
  );
  const groups = useMemo(() => groupHits(hits, collections), [hits, collections]);
  // The first result until another is chosen — so ⏎ right after typing opens it.
  const current = hits.find((hit) => hitId(hit) === cursor) ?? hits[0] ?? null;

  const showInCollection = (hit: SearchHit) => {
    if (hit.kind === "request") openRequest(hit.request.id);
    useApiTreeStore.getState().revealNode(hit.kind, hitId(hit));
  };
  const open = (hit: SearchHit) => {
    setCursor(hitId(hit));
    if (hit.kind === "request") openRequest(hit.request.id);
    else useApiStore.getState().openEntityTab("folder", hit.folder.id, { preview: true });
  };

  keys.current = {
    move: (step) => {
      if (hits.length === 0) return;
      const at = current ? hits.indexOf(current) : -1;
      const next = hitId(hits[(at + step + hits.length) % hits.length]);
      setCursor(next);
      listRef.current?.querySelector(`[data-cf-hit="${CSS.escape(next)}"]`)?.scrollIntoView({ block: "nearest" });
    },
    open: () => {
      if (current) open(current);
    },
  };
  useEffect(
    () => () => {
      keys.current = null;
    },
    [keys],
  );

  const resultMenuItems = (hit: SearchHit): MenuItem[] => [
    { label: t("api.open"), icon: FileCode2, onClick: () => open(hit) },
    { label: t("api.showInCollection"), icon: LocateFixed, onClick: () => showInCollection(hit) },
  ];

  if (groups.length === 0) {
    return (
      <p className="px-4 py-4 text-center text-[12px] text-[var(--cf-text-muted)]">
        {t("api.searchNoResults", { query: query.trim() })}
      </p>
    );
  }

  return (
    <div ref={listRef} className="min-h-0 flex-1 overflow-auto px-2 pb-2.5 pt-1">
      {groups.map((group) => (
        <section key={group.collectionId} className="mb-1.5">
          <div className={`${sectionLabelClass} pl-1.5 pr-1.5 pt-1.5`}>
            <Boxes size={13} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">{group.collectionName}</span>
            <span className="shrink-0 tabular-nums">{group.hits.length}</span>
          </div>
          {group.hits.map((hit) => {
            const path = folderPath(hit.kind === "request" ? hit.request.folder_id : hit.folder.parent_id, folders);
            const place = hit.kind === "request" ? PLACE_LABEL[hit.place] : undefined;
            const second = [path, place ? t(place) : ""].filter(Boolean).join(" · ");
            return (
              <div key={hitId(hit)} data-cf-hit={hitId(hit)} className="group/hit relative">
                <button
                  type="button"
                  onClick={() => open(hit)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setResultMenu({ x: event.clientX, y: event.clientY, hit });
                  }}
                  aria-current={hit === current || undefined}
                  className={rowClass(hit === current, "py-1.5 pr-8")}
                >
                  {hit.kind === "request" ? (
                    <MethodBadge protocol={hit.request.protocol} method={hit.request.method} />
                  ) : (
                    <Folder size={14} className="shrink-0 text-[var(--cf-text-muted)]" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] text-[var(--cf-text)]">
                      {hit.kind === "request" ? hit.request.name : hit.folder.name}
                    </span>
                    {second && <span className="block truncate text-[11px] text-[var(--cf-text-muted)]">{second}</span>}
                  </span>
                </button>
                <div className="absolute right-1 top-1/2 -translate-y-1/2 opacity-0 group-hover/hit:opacity-100 focus-within:opacity-100">
                  <Tooltip label={t("api.showInCollection")}>
                    <button
                      type="button"
                      onClick={() => showInCollection(hit)}
                      aria-label={t("api.showInCollection")}
                      className={iconButtonClass({ size: "xs" })}
                    >
                      <LocateFixed size={13} />
                    </button>
                  </Tooltip>
                </div>
              </div>
            );
          })}
        </section>
      ))}
      {total > hits.length && (
        <p className="px-2 py-1.5 text-center text-[11.5px] leading-snug text-[var(--cf-text-muted)]">
          {t("api.search.more", { shown: hits.length, total })}
        </p>
      )}
      {resultMenu && (
        <ContextMenu x={resultMenu.x} y={resultMenu.y} items={resultMenuItems(resultMenu.hit)} onClose={() => setResultMenu(null)} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Environments
// ---------------------------------------------------------------------------

function EnvironmentsSection({ onManage }: { onManage: () => void }) {
  const t = useT();
  const environments = useApiStore((s) => s.environments);
  const activeEnvironmentId = useApiStore((s) => s.activeEnvironmentId);
  const setActiveEnvironment = useApiStore((s) => s.setActiveEnvironment);

  const globals = environments.find((e) => e.is_global);
  const selectable = environments.filter((e) => !e.is_global);

  const row = (
    key: string,
    label: string,
    active: boolean,
    onClick: () => void,
    icon?: React.ReactNode,
  ) => (
    <button
      key={key}
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={rowClass(active, "h-[30px]")}
    >
      {icon ?? <span className="w-3.5 shrink-0" />}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {active && <Check size={14} className="shrink-0 text-[var(--cf-accent)]" />}
    </button>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={`${sectionLabelClass} shrink-0 pl-3.5 pr-2 pt-1`}>
        <span className="min-w-0 flex-1 truncate">{t("api.environments")}</span>
        <ToolbarButton onClick={onManage} title={t("api.env.manage")}>
          <Settings2 size={15} />
        </ToolbarButton>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-2 pb-2.5">
        {row("none", t("api.env.noEnvironment"), activeEnvironmentId === null, () =>
          setActiveEnvironment(null),
        )}
        {selectable.map((environment) =>
          row(environment.id, environment.name, activeEnvironmentId === environment.id, () =>
            setActiveEnvironment(environment.id),
          ),
        )}
        {/* Globals is never "selected" — it's in scope for every send — so it opens the editor
            instead of switching anything. */}
        {globals &&
          row(
            globals.id,
            t("api.env.globals"),
            false,
            onManage,
            <Globe size={14} className="shrink-0 text-[var(--cf-text-faint)]" />,
          )}
        {selectable.length === 0 && (
          <button
            type="button"
            onClick={onManage}
            className={buttonClass({ variant: "ghost", size: "sm", className: "mt-1 w-full" })}
          >
            <Plus size={13} />
            {t("api.env.new")}
          </button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The sidebar
// ---------------------------------------------------------------------------

export function ApiSidebar() {
  const t = useT();
  const setSize = useLayoutStore((s) => s.setSize);
  const commitSize = useLayoutStore((s) => s.commitSize);
  const fold = useCollapsiblePanel("apiSidebarWidth");
  const width = fold.width;
  const createCollection = useApiStore((s) => s.createCollection);
  const collections = useApiStore((s) => s.collections);
  const openTabs = useApiStore((s) => s.openTabs);
  const entityTabs = useApiStore((s) => s.entityTabs);
  const activeTabId = useApiStore((s) => s.activeTabId);
  const openModal = useApiModalStore((s) => s.openApiModal);
  const conflicts = useCollabStore((s) => s.conflicts);

  const section = useApiTreeStore((s) => s.section);
  const setSection = useApiTreeStore((s) => s.setSection);
  const query = useApiTreeStore((s) => s.query);
  const setQuery = useApiTreeStore((s) => s.setQuery);
  /** The one floating menu this sidebar has room for: «Nuevo», or everything behind the ellipsis. */
  const [menu, setMenu] = useState<{ which: "new" | "more"; rect: DOMRect } | null>(null);
  const chord = useShortcutChord();
  const searchKeys = useRef<SearchKeys | null>(null);

  const sections: { id: ApiSidebarSection; label: string }[] = [
    { id: "collections", label: t("api.collections") },
    { id: "environments", label: t("api.environments") },
    { id: "history", label: t("api.history") },
  ];

  const newCollection = async () => {
    const created = await createCollection(t("api.untitledCollection"));
    if (created) {
      useToastStore.getState().pushToast(t("api.toast.collectionCreated", { name: created.name }), "success");
    }
  };

  // The runner always runs *something*: whatever collection the focused tab belongs to — a
  // request's, or the one whose settings are open — or the first one, so the button doesn't need
  // a picker of its own.
  const runnerCollectionId =
    openTabs.find((tab) => tab.id === activeTabId)?.collectionId ??
    entityTabs.find((tab) => tab.id === activeTabId)?.collectionId ??
    collections[0]?.id ??
    null;

  const current = collections.find((collection) => collection.id === runnerCollectionId) ?? null;

  /** Exporting acts on the same collection the run button does, and the menu's heading names it. */
  const overflowItems: MenuItem[] = [
    ...(current
      ? EXPORT_FORMATS.map((format) => ({
          label: t(format.label),
          icon: Share2,
          onClick: () => openModal({ kind: "export", collectionId: current.id, format: format.id }),
        }))
      : []),
    { label: t("contract.menu"), icon: FileDiff, separated: true, onClick: () => openModal({ kind: "contract" }) },
    { label: t("api.cookies"), icon: Cookie, onClick: () => openModal({ kind: "cookies" }) },
    {
      label: t("api.settings.title"),
      icon: Settings,
      onClick: () => useUiStore.getState().openApiSettings(),
    },
  ];

  const newItems: MenuItem[] = [
    { label: t("api.newRequest"), icon: FileCode2, onClick: () => useApiStore.getState().openScratchTab() },
    { label: t("api.ai.requestMenu"), icon: AiWand, onClick: () => openModal({ kind: "aiRequest" }) },
    { label: t("api.routes.menu"), icon: FolderCode, onClick: () => openModal({ kind: "repoRoutes" }) },
    { label: t("api.newCollection"), icon: Boxes, separated: true, onClick: () => void newCollection() },
  ];

  /**
   * ⌘P: the collections' search box, the way "go to file" is a search box in the editor. Unfolds
   * the explorer first when it is folded to a bar. Not tied to an element — the bar has none of its
   * own to hold — which is safe because `api` is only live while this workspace is on screen.
   */
  const searchRef = useRef<HTMLInputElement>(null);
  useShortcutHandlers({
    "api.goToRequest": () => {
      if (useApiModalStore.getState().modal !== null) return false;
      if (fold.collapsed) fold.expand();
      setSection("collections");
      // Two frames: one for the section (and the unfolded panel) to render, one for the field.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          searchRef.current?.focus();
          searchRef.current?.select();
        }),
      );
    },
  });

  // Folded to a bar by dragging the seam past the minimum; a click unfolds it at the suggested width.
  if (fold.collapsed) {
    return (
      <CollapsedPanelBar
        tour="api-sidebar"
        label={t("api.title")}
        title={t("api.sidebarExpand")}
        onExpand={fold.expand}
      />
    );
  }

  return (
    <>
      <div data-tour="api-sidebar" {...fold.panelProps} className={`${explorerClass} h-full overflow-hidden`}>
        {/* The explorer's head is its three sections — one segmented control rather than a title
            over a row of pills: the title row of the window already says "API client". */}
        <div className="flex h-11 shrink-0 items-center px-2.5">
          <div role="group" aria-label={t("api.title")} className={segTrackClass({ full: true, className: "min-w-0 flex-1" })}>
            {sections.map((entry) => {
              const active = section === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => setSection(entry.id)}
                  aria-pressed={active}
                  // Truncated in a narrow explorer, so the native title is the fallback that reads
                  // the whole word.
                  title={entry.label}
                  // Sized by its word, not an equal third: "Colecciones" is half again as long as
                  // the other two, and equal thirds cut it off at the explorer's default width.
                  className={segItemClass(active, { className: "min-w-0 flex-auto" })}
                >
                  {active && <ActivePill layoutId="cf-api-section-pill" variant="raised" />}
                  <span className="relative truncate">{entry.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* The tools, each in the same place whichever section is showing: what creates and what brings
            in, by name; then what acts on the collection in hand, and the rest under «…». Creating
            asks what, with the request first because that is the common errand: needing a collection
            before trying a URL is the friction scratch requests exist to remove. */}
        <div data-tour="api-sidebar-actions" className="flex shrink-0 items-center gap-1 pb-2 pl-2.5 pr-2">
          <button
            type="button"
            onClick={(event) => setMenu({ which: "new", rect: event.currentTarget.getBoundingClientRect() })}
            aria-haspopup="menu"
            aria-expanded={menu?.which === "new"}
            className={buttonClass({ variant: "primary", size: "sm", className: "shrink-0" })}
          >
            <Plus size={14} />
            {t("api.newButton")}
            <ChevronDown size={12} className="-mr-0.5 opacity-70" />
          </button>
          <button
            type="button"
            onClick={() => openModal({ kind: "import" })}
            title={t("api.import.title")}
            className={buttonClass({ variant: "secondary", size: "sm", className: "min-w-0 shrink" })}
          >
            <Download size={14} className="shrink-0" />
            <span className="truncate">{t("api.import.title")}</span>
          </button>
          <span className="flex-1" />
          <ToolbarButton
            onClick={() => current && openModal({ kind: "runner", collectionId: current.id, folderId: null })}
            disabled={current === null}
            title={current ? t("api.runner.runNamed", { name: current.name }) : t("api.runner.title")}
          >
            <Play size={15} />
          </ToolbarButton>
          {/* Its own button rather than a line under «…»: pasting an invitation code is the first thing
              a new team member does here. */}
          <ToolbarButton onClick={() => openModal({ kind: "collab" })} title={t("api.collab.joinHint")}>
            <Users size={15} />
          </ToolbarButton>
          {conflicts.length > 0 && (
            <ToolbarButton
              onClick={() => openModal({ kind: "conflicts" })}
              title={t("api.conflict.subtitle", { n: String(conflicts.length) })}
            >
              <span className="relative flex items-center justify-center text-[var(--cf-warning)]">
                <ShieldAlert size={15} />
                <span className="absolute -right-1 -top-1 h-1.5 w-1.5 rounded-full bg-[var(--cf-warning)]" />
              </span>
            </ToolbarButton>
          )}
          <ToolbarButton
            onClick={(event) => setMenu({ which: "more", rect: event.currentTarget.getBoundingClientRect() })}
            title={t("api.moreActions")}
          >
            <MoreHorizontal size={15} />
          </ToolbarButton>
        </div>

        {/* A row of its own, over the tree it filters: beside the buttons it was left with room for a
            word. */}
        {section === "collections" && (
          <div className="shrink-0 pb-2 pl-2.5 pr-2">
            <label
              className={fieldClass({
                size: "sm",
                className:
                  "flex w-full cursor-text items-center gap-1.5 pl-2 pr-1 focus-within:border-[var(--cf-accent)] focus-within:shadow-[0_0_0_3px_color-mix(in_oklab,var(--cf-accent)_20%,transparent)]",
              })}
            >
              <Search size={14} className="shrink-0 text-[var(--cf-text-faint)]" />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || !query.trim()) return;
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    searchKeys.current?.move(e.key === "ArrowDown" ? 1 : -1);
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    searchKeys.current?.open();
                  } else if (e.key === "Escape") {
                    e.stopPropagation();
                    setQuery("");
                  }
                }}
                placeholder={t("api.searchPlaceholder")}
                aria-label={t("api.searchPlaceholder")}
                className="h-full min-w-0 flex-1 bg-transparent text-[12px] text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-faint)]"
              />
              {query ? (
                <Tooltip label={t("api.clearSearch")}>
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label={t("api.clearSearch")}
                    className={iconButtonClass({ size: "xs" })}
                  >
                    <X size={13} />
                  </button>
                </Tooltip>
              ) : (
                chord("api.goToRequest") && <Kbd>{chord("api.goToRequest")}</Kbd>
              )}
            </label>
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col">
          {section === "collections" ? (
            query.trim() ? (
              <SearchResults query={query} keys={searchKeys} />
            ) : (
              <CollectionTree />
            )
          ) : section === "environments" ? (
            <EnvironmentsSection onManage={() => openModal({ kind: "environments" })} />
          ) : (
            <HistoryList />
          )}
        </div>
      </div>

      {/* Seamless: the explorer draws its own right hairline. */}
      <PanelSeam fold={fold}
        axis="x"
        value={width}
        min={WIDTH_MIN}
        max={WIDTH_MAX}
        onChange={(value) => setSize("apiSidebarWidth", value)}
        onCommit={(value) => commitSize("apiSidebarWidth", value)}
        seamless
      />

      {menu && (
        <ContextMenu
          x={menu.rect.left}
          y={menu.rect.bottom}
          anchor={{ top: menu.rect.top, bottom: menu.rect.bottom, left: menu.rect.left, right: menu.rect.right }}
          heading={menu.which === "more" && current ? t("api.export.named", { name: current.name }) : undefined}
          items={menu.which === "new" ? newItems : overflowItems}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
}
