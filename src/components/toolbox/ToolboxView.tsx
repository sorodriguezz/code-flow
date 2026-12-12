/**
 * «Herramientas» — the developer toolbox: a searchable list of tools on the left, grouped by what
 * they do, and on the right the open tool or, when none is, the landing page.
 *
 * Everything runs in the webview and nothing leaves the machine — the reason to have these in the
 * app rather than on the websites people paste production tokens into (user, 2026-10-23: «métele
 * un montón de herramientas altiro para que en verdad valga la pena»).
 *
 * The list (2026-11-23): favourites and the recently opened on top, arrow keys through the results,
 * a seam to resize it and fold it to a bar like the other side panels, and two ways in that start
 * from the data rather than from the tool's name — «Pegar y detectar», and the search box offering
 * «Abrir en …» when what was typed into it is a token, a timestamp or a JSON document.
 *
 * Sixty-four names in one run was a wall (user, 2026-12-05: «muy monótona»), so while browsing the
 * categories are folded groups with their count, and only the open tool's is unfolded. A search
 * still answers with a flat list: a question's answer should not hide behind a chevron.
 */
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, ClipboardPaste, LayoutGrid, ScanSearch, Search, Star, Wrench } from "lucide-react";
import { useT } from "../../state/languageStore";
import { ensureToolboxLoaded, useToolboxStore, useToolField } from "../../state/toolboxStore";
import { useLayoutStore } from "../../state/layoutStore";
import { useToastStore } from "../../state/toastStore";
import { CATEGORY_ICON, CATEGORY_LABEL_KEY, searchTools, TOOL_CATEGORIES, toolById, TOOLS, type ToolCategory, type ToolEntry } from "../../lib/toolbox/catalog";
import { detectTools, type Detection } from "../../lib/toolbox/detect";
import { toolHelp } from "../../lib/toolbox/help";
import { clipboardReadText } from "../../lib/tauri/commands";
import { explorerClass, fieldClass, rowClass, sectionLabelClass } from "../common/recipes";
import { iconButtonClass } from "../common/Button";
import { Tooltip } from "../common/Tooltip";
import { ErrorBoundary } from "../common/ErrorBoundary";
import { ResizeHandle } from "../common/ResizeHandle";
import { CollapsedPanelBar, useCollapsiblePanel } from "../common/CollapsedPanelBar";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { TOOL_COMPONENTS } from "./registry";
import { ToolGuide, ToolHeader } from "./ToolFrame";
import { ToolboxHome } from "./ToolboxHome";
import type { TranslationKey } from "../../lib/i18n/translations";

const LIST_MIN = 200;
const LIST_MAX = 400;

/** Opens what was detected, with the text in the tool's input. */
function openDetection(detection: Detection, text: string) {
  useToolboxStore.getState().sendTo(detection.tool, text, detection.extra, detection.field);
}

/** A run of rows in the list: favourites, recents, a search's hits in a category, or a category. */
interface Section {
  key: string;
  label: string;
  tools: ToolEntry[];
  /** Set for a category while browsing: the section is a group that folds. */
  category?: ToolCategory;
}

export function ToolboxView() {
  const t = useT();
  const activeId = useToolboxStore((s) => s.activeId);
  const home = useToolboxStore((s) => s.home);
  const loaded = useToolboxStore((s) => s.loaded);
  const open = useToolboxStore((s) => s.open);
  const goHome = useToolboxStore((s) => s.goHome);
  const recent = useToolboxStore((s) => s.recent);
  const favorites = useToolboxStore((s) => s.favorites);
  const toggleFavorite = useToolboxStore((s) => s.toggleFavorite);
  const [query, setQuery] = useToolField("_view", "query", "");
  // Which categories are unfolded — for the session, like everything else the view remembers.
  const [unfolded, setUnfolded] = useToolField<ToolCategory[]>("_view", "unfolded", []);
  const searchRef = useRef<HTMLInputElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const listWidth = Math.max(LIST_MIN, useLayoutStore((s) => s.sizes.toolboxListWidth));
  const setSize = useLayoutStore((s) => s.setSize);
  const commitSize = useLayoutStore((s) => s.commitSize);
  const fold = useCollapsiblePanel("toolboxListWidth");
  /** Which result the arrow keys are on; -1 is none, and Enter then opens the first. */
  const [cursor, setCursor] = useState(-1);

  useEffect(() => {
    ensureToolboxLoaded();
  }, []);

  const searching = query.trim().length > 0;
  const hits = useMemo(() => searchTools(query, (tool) => `${t(tool.titleKey)} ${t(tool.descriptionKey)}`), [query, t]);
  // Data typed or pasted into the search box rather than a tool's name: offer to open it.
  const detections = useMemo(() => (searching ? detectTools(query) : []), [query, searching]);
  const active = toolById(activeId) ?? hits[0];
  const shown = home ? undefined : active;
  const Tool = shown ? TOOL_COMPONENTS[shown.id] : null;
  const guide = shown ? toolHelp(shown.id).guide : undefined;

  // The open tool's category unfolds with it, however the tool was opened — a card, the palette,
  // «Enviar a». Only when the tool changes: a group the user folds stays folded.
  const shownCategory = loaded ? shown?.category : undefined;
  const shownId = shown?.id;
  useEffect(() => {
    if (shownCategory && !unfolded.includes(shownCategory)) setUnfolded([...unfolded, shownCategory]);
  }, [shownId, shownCategory]);

  // The rows in the order they are drawn. Favourites and recents only while browsing: a search is
  // a question, and its answer is the matching tools.
  const sections = useMemo(() => {
    const out: Section[] = [];
    if (!searching) {
      const fav = favorites.map(toolById).filter((tool): tool is ToolEntry => Boolean(tool));
      if (fav.length) out.push({ key: "fav", label: t("toolbox.favorites"), tools: fav });
      const rec = recent
        .filter((id) => !favorites.includes(id))
        .map(toolById)
        .filter((tool): tool is ToolEntry => Boolean(tool));
      if (rec.length) out.push({ key: "recent", label: t("toolbox.recent"), tools: rec });
    }
    for (const cat of TOOL_CATEGORIES) {
      const tools = hits.filter((tool) => tool.category === cat);
      if (tools.length) out.push({ key: cat, label: t(CATEGORY_LABEL_KEY[cat]), tools, category: searching ? undefined : cat });
    }
    return out;
  }, [searching, favorites, recent, hits, t]);
  const isFolded = (section: Section) => Boolean(section.category) && !unfolded.includes(section.category as ToolCategory);
  // What the arrow keys walk: the rows on screen, so not those of a folded group.
  const flat = sections.filter((section) => !isFolded(section)).flatMap((section) => section.tools);

  useEffect(() => setCursor(-1), [query]);
  useEffect(() => {
    if (cursor < 0) return;
    navRef.current?.querySelector<HTMLElement>(`[data-cursor="${cursor}"]`)?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  const detectClipboard = () => {
    void clipboardReadText()
      .then((text) => {
        const toast = useToastStore.getState().pushToast;
        if (!text.trim()) return toast(t("toolbox.detectEmpty"), "info");
        const [best] = detectTools(text);
        if (!best) return toast(t("toolbox.detectNone"), "info");
        openDetection(best, text);
        toast(t("toolbox.detected", { kind: t(`toolbox.kind.${best.kind}` as TranslationKey) }), "success");
      })
      .catch(() => {});
  };

  // ⌘P (and ⌘F, which did it before the registry) goes to the search box — unfolding the list when
  // it is folded away — and ⌘⇧V is «Pegar y detectar».
  const focusSearch = () => {
    if (fold.collapsed) {
      fold.expand();
      requestAnimationFrame(() => requestAnimationFrame(() => searchRef.current?.focus()));
      return;
    }
    searchRef.current?.focus();
    searchRef.current?.select();
  };
  useShortcutHandlers({ "toolbox.searchTool": focusSearch, "toolbox.detectClipboard": detectClipboard });

  let index = -1;
  /** `nested`: a row inside an unfolded category — quieter than the category's own header, so the
   *  headers stay what the eye walks down (user, 2026-12-07: unfolded, the groups got lost). */
  const row = (tool: ToolEntry, section: string, nested = false) => {
    const Icon = tool.icon;
    const at = ++index;
    const starred = favorites.includes(tool.id);
    const current = tool.id === shown?.id;
    return (
      <div key={`${section}:${tool.id}`} className="group relative">
        <button
          type="button"
          data-cursor={at}
          className={`${rowClass(current, nested ? "h-[28px] pr-7" : "h-[30px] pr-7")} ${at === cursor ? "ring-1 ring-inset ring-[var(--cf-accent)]" : ""}`}
          aria-current={current ? "true" : undefined}
          onClick={() => open(tool.id)}
        >
          <Icon size={nested ? 13 : 14} className={`shrink-0 ${current ? "text-[var(--cf-accent)]" : nested ? "text-[var(--cf-text-faint)]" : "text-[var(--cf-text-muted)]"}`} />
          <span className={`min-w-0 flex-1 truncate ${nested ? `text-[12.5px] ${current ? "" : "text-[var(--cf-text-muted)] group-hover:text-[var(--cf-text)]"}` : ""}`}>{t(tool.titleKey)}</span>
        </button>
        {/* The star sits over the row's right end: lit when the tool is a favourite, otherwise only
            under the pointer, so the list stays a list of names. */}
        <button
          type="button"
          onClick={() => toggleFavorite(tool.id)}
          aria-label={starred ? t("toolbox.unfavorite") : t("toolbox.favorite")}
          title={starred ? t("toolbox.unfavorite") : t("toolbox.favorite")}
          aria-pressed={starred}
          className={`absolute right-1 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-[var(--cf-text-faint)] hover:text-[var(--cf-warning)] focus:opacity-100 ${
            starred ? "text-[var(--cf-warning)] opacity-100" : "opacity-0 group-hover:opacity-100"
          }`}
        >
          <Star size={12} className={starred ? "fill-current" : ""} />
        </button>
      </div>
    );
  };

  /** A category while browsing: a header that folds its rows, with how many there are. */
  const group = (section: Section, category: ToolCategory) => {
    const folded = isFolded(section);
    const Icon = CATEGORY_ICON[category];
    const body = `toolbox-group-${category}`;
    return (
      <div key={section.key} className="mt-0.5">
        <button
          type="button"
          aria-expanded={!folded}
          aria-controls={body}
          className="flex h-[30px] w-full items-center gap-1.5 rounded-md px-1.5 text-left text-[13px] font-semibold text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
          onClick={() => setUnfolded(folded ? [...unfolded, category] : unfolded.filter((other) => other !== category))}
        >
          <ChevronRight size={13} aria-hidden className={`shrink-0 text-[var(--cf-text-faint)] transition-transform duration-100 motion-reduce:transition-none ${folded ? "" : "rotate-90"}`} />
          <Icon size={13} aria-hidden className="shrink-0 text-[var(--cf-text-muted)]" />
          <span className="min-w-0 flex-1 truncate">{section.label}</span>
          <span className="shrink-0 pr-1 text-[11.5px] font-medium tabular-nums text-[var(--cf-text-faint)]">{section.tools.length}</span>
        </button>
        {/* The rows hang off a guide line dropped from the header's chevron, indented past it, and
            the open group ends with a little air — so where one category stops and the next header
            starts reads at a glance. */}
        <div id={body} hidden={folded} className="mb-2 ml-[12px] border-l border-[var(--cf-border)] pl-1.5">
          {folded ? null : section.tools.map((tool) => row(tool, section.key, true))}
        </div>
      </div>
    );
  };
  const firstGroup = sections.findIndex((section) => section.category);

  return (
    <div className="flex h-full min-h-0 w-full">
      {fold.collapsed ? (
        <CollapsedPanelBar label={t("tabbar.toolbox")} title={t("common.expandPanel")} onExpand={fold.expand} />
      ) : (
        <>
          <aside style={{ width: listWidth }} className={explorerClass}>
            <div className="flex shrink-0 items-center gap-2 pb-2 pl-3.5 pr-2 pt-3">
              <Wrench size={15} className="shrink-0 text-[var(--cf-text)]" aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[14px] font-semibold leading-tight text-[var(--cf-text)]">{t("tabbar.toolbox")}</div>
                <div className="truncate text-[11px] text-[var(--cf-text-faint)]">{t("toolbox.subtitle", { n: TOOLS.length })}</div>
              </div>
              <Tooltip label={t("toolbox.home")} description={t("toolbox.homeHint")}>
                <button type="button" onClick={goHome} aria-label={t("toolbox.home")} aria-current={home ? "page" : undefined} className={iconButtonClass({ size: "xs", active: home })}>
                  <LayoutGrid size={13} />
                </button>
              </Tooltip>
              <Tooltip label={t("toolbox.detect")} description={t("toolbox.detectHint")}>
                <button type="button" onClick={detectClipboard} aria-label={t("toolbox.detect")} className={iconButtonClass({ size: "xs" })}>
                  <ClipboardPaste size={13} />
                </button>
              </Tooltip>
            </div>
            <div className="relative shrink-0 px-2.5 pb-2">
              <Search size={13} className="pointer-events-none absolute left-[18px] top-[9px] text-[var(--cf-text-faint)]" />
              <input
                ref={searchRef}
                className={fieldClass({ size: "sm", className: "w-full pl-7" })}
                value={query}
                placeholder={t("toolbox.searchOrPaste")}
                aria-label={t("toolbox.search")}
                spellCheck={false}
                role="combobox"
                aria-expanded
                aria-controls="toolbox-tool-list"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    if (!flat.length) return;
                    const step = e.key === "ArrowDown" ? 1 : -1;
                    setCursor((c) => (c < 0 ? (step > 0 ? 0 : flat.length - 1) : (c + step + flat.length) % flat.length));
                  } else if (e.key === "Enter") {
                    const picked = cursor >= 0 ? flat[cursor] : undefined;
                    // Data rather than a name, with no tool matching it by name: open what it is.
                    if (!picked && !hits.length && detections[0]) openDetection(detections[0], query);
                    else if (picked ?? hits[0]) open((picked ?? hits[0]).id);
                  } else if (e.key === "Escape") {
                    setQuery("");
                  }
                }}
              />
            </div>
            <nav ref={navRef} id="toolbox-tool-list" aria-label={t("tabbar.toolbox")} className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
              {detections.length > 0 && (
                <div className="pb-1">
                  <div className={sectionLabelClass}>{t("toolbox.detected", { kind: t(`toolbox.kind.${detections[0].kind}` as TranslationKey) })}</div>
                  {detections.slice(0, 3).map((detection) => {
                    const tool = toolById(detection.tool);
                    if (!tool) return null;
                    const Icon = tool.icon;
                    return (
                      <button
                        key={`detect:${detection.tool}`}
                        type="button"
                        className={rowClass(false, "h-[30px]")}
                        onClick={() => openDetection(detection, query)}
                      >
                        <ScanSearch size={14} className="shrink-0 text-[var(--cf-accent)]" />
                        <span className="min-w-0 flex-1 truncate">{t("toolbox.openIn", { tool: t(tool.titleKey) })}</span>
                        <Icon size={12} className="shrink-0 text-[var(--cf-text-faint)]" />
                      </button>
                    );
                  })}
                </div>
              )}
              {sections.map((section, i) =>
                section.category ? (
                  <div key={section.key}>
                    {i === firstGroup ? <div className={sectionLabelClass}>{t("toolbox.all")}</div> : null}
                    {group(section, section.category)}
                  </div>
                ) : (
                  <div key={section.key}>
                    <div className={sectionLabelClass}>{section.label}</div>
                    {section.tools.map((tool) => row(tool, section.key))}
                  </div>
                ),
              )}
            </nav>
          </aside>
          <ResizeHandle
            axis="x"
            value={listWidth}
            min={LIST_MIN}
            max={LIST_MAX}
            onChange={(value) => setSize("toolboxListWidth", value)}
            onCommit={(value) => commitSize("toolboxListWidth", value)}
            {...fold.handleProps}
            // The explorer draws its own right border; a second line a pixel away read as doubled.
            seamless
          />
        </>
      )}
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Nothing until the stored tool is known: the landing would flash before the tool that
            was open last time replaced it. */}
        {!loaded ? null : shown ? (
          <>
            <ToolHeader tool={shown} />
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4">
              <ErrorBoundary resetKey={shown.id}>
                <Suspense fallback={null}>{Tool ? <Tool /> : null}</Suspense>
              </ErrorBoundary>
            </div>
            {guide ? <ToolGuide key={shown.id} tool={shown.id} guide={guide} /> : null}
          </>
        ) : (
          <ToolboxHome />
        )}
      </main>
    </div>
  );
}
