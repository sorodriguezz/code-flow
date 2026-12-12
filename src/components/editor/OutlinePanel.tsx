import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDownAZ, Crosshair, ListOrdered, Loader2, Search, X } from "lucide-react";
import { useEditorSymbolsStore } from "../../state/editorSymbolsStore";
import { useEditorStatusStore } from "../../state/editorStatusStore";
import { useT } from "../../state/languageStore";
import {
  filterOutline,
  flattenOutline,
  kindGlyph,
  sameSymbol,
  sortOutline,
  symbolChainAt,
  toneColor,
} from "../../lib/outlineSymbols";

const iconToggleClass = (on: boolean) =>
  `flex h-[22px] w-[22px] items-center justify-center rounded-md transition-colors ${
    on
      ? "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]"
      : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
  }`;

/** Session-wide, like the panel itself: a preference for how to read outlines, not one file's. */
let rememberedFollow = true;
let rememberedSort: "position" | "name" = "position";

/**
 * The Outline panel: the focused pane's symbols as a tree — filter, follow the caret, sort by
 * position or name, click to go.
 *
 * The symbols come from the pane's path bar (`SymbolCrumbs`, through `editorSymbolsStore`), which
 * asks Monaco for them anyway; this panel never asks a second time.
 */
export function OutlinePanel({ headerAction }: { headerAction?: ReactNode }) {
  const t = useT();
  const current = useEditorSymbolsStore((s) => s.current);
  // The caret, for "follow": only the focused pane's, which is the one whose symbols are shown.
  const line = useEditorStatusStore((s) => (s.status && current && s.status.groupId === current.groupId ? s.status.line : 0));
  const column = useEditorStatusStore((s) => (s.status && current && s.status.groupId === current.groupId ? s.status.column : 0));
  const [filter, setFilter] = useState("");
  const [follow, setFollow] = useState(rememberedFollow);
  const [sort, setSort] = useState(rememberedSort);
  const listRef = useRef<HTMLDivElement>(null);

  const rows = useMemo(() => {
    if (!current) return [];
    return flattenOutline(filterOutline(sortOutline(current.symbols, sort), filter));
  }, [current, sort, filter]);
  const here = useMemo(() => {
    if (!current || !follow || !line) return undefined;
    const chain = symbolChainAt(current.symbols, line, column);
    return chain[chain.length - 1];
  }, [current, follow, line, column]);

  // Keep the caret's symbol in sight while following — only when it changes, so scrolling the list
  // by hand is not fought on every keystroke.
  const hereKey = here ? `${here.name}:${here.startLine}` : "";
  useEffect(() => {
    if (!hereKey) return;
    listRef.current?.querySelector<HTMLElement>("[data-outline-here]")?.scrollIntoView({ block: "nearest" });
  }, [hereKey]);

  let body: ReactNode;
  if (!current) body = <p className="px-4 py-6 text-center text-[12px] text-[var(--cf-text-faint)]">{t("editor.outlineNoFile")}</p>;
  else if (current.pending && current.symbols.length === 0)
    body = (
      <p className="flex items-center justify-center gap-2 px-4 py-6 text-[12px] text-[var(--cf-text-faint)]">
        <Loader2 size={12} className="animate-spin" />
        {t("editor.outlineLoading")}
      </p>
    );
  else if (current.symbols.length === 0) body = <p className="px-4 py-6 text-center text-[12px] text-[var(--cf-text-faint)]">{t("editor.outlineEmpty")}</p>;
  else if (rows.length === 0) body = <p className="px-4 py-6 text-center text-[12px] text-[var(--cf-text-faint)]">{t("editor.outlineNoMatch")}</p>;
  else
    body = rows.map(({ symbol, depth }) => {
      const { glyph, tone } = kindGlyph(symbol.kind);
      const on = sameSymbol(symbol, here);
      return (
        <button
          key={`${depth}:${symbol.name}:${symbol.startLine}:${symbol.startColumn}`}
          type="button"
          data-outline-here={on || undefined}
          onClick={() => current.reveal(symbol.nameLine, symbol.nameColumn)}
          style={{ paddingLeft: 12 + depth * 14 }}
          className={`relative flex h-[26px] w-full shrink-0 items-center gap-2 pr-3 text-left text-[12.5px] ${
            on ? "bg-[var(--cf-accent-soft)] text-[var(--cf-text)]" : "text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
          }`}
        >
          {on && <span aria-hidden className="absolute inset-y-1 left-0 w-[2px] rounded-full bg-[var(--cf-accent-fill)]" />}
          <span aria-hidden className="w-3.5 shrink-0 text-center font-mono text-[10px] font-bold" style={{ color: toneColor(tone) }}>
            {glyph}
          </span>
          <span className="min-w-0 truncate">{symbol.name}</span>
          {symbol.detail && <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--cf-text-faint)]">{symbol.detail}</span>}
          <span className="ml-auto shrink-0 font-mono text-[10.5px] text-[var(--cf-text-faint)]">{symbol.startLine}</span>
        </button>
      );
    });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-1.5 border-b border-[var(--cf-border)] px-3 py-2">
        <span className="min-w-0 truncate text-[12px] font-semibold text-[var(--cf-text-muted)]">{t("editor.outline")}</span>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => {
              rememberedFollow = !follow;
              setFollow(!follow);
            }}
            aria-pressed={follow}
            title={t("editor.outlineFollow")}
            aria-label={t("editor.outlineFollow")}
            className={iconToggleClass(follow)}
          >
            <Crosshair size={12} />
          </button>
          <button
            type="button"
            onClick={() => {
              const next = sort === "position" ? "name" : "position";
              rememberedSort = next;
              setSort(next);
            }}
            title={t(sort === "position" ? "editor.outlineSortName" : "editor.outlineSortPosition")}
            aria-label={t(sort === "position" ? "editor.outlineSortName" : "editor.outlineSortPosition")}
            className={iconToggleClass(false)}
          >
            {sort === "position" ? <ListOrdered size={12} /> : <ArrowDownAZ size={12} />}
          </button>
          {headerAction}
        </div>
      </div>
      {current && current.symbols.length > 0 && (
        <div className="border-b border-[var(--cf-border)] px-2 py-1.5">
          <div className="flex h-[24px] items-center gap-1.5 rounded-md border border-[var(--cf-border)] px-2 focus-within:border-[var(--cf-accent)]">
            <Search size={11} className="shrink-0 text-[var(--cf-text-faint)]" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && filter) {
                  e.preventDefault();
                  e.stopPropagation();
                  setFilter("");
                }
                if (e.key === "Enter" && rows[0]) current.reveal(rows[0].symbol.nameLine, rows[0].symbol.nameColumn);
              }}
              placeholder={t("editor.outlineFilter")}
              aria-label={t("editor.outlineFilter")}
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-[var(--cf-text-faint)]"
            />
            {filter && (
              <button type="button" onClick={() => setFilter("")} aria-label={t("common.close")} className="shrink-0 text-[var(--cf-text-faint)] hover:text-[var(--cf-text)]">
                <X size={11} />
              </button>
            )}
          </div>
        </div>
      )}
      <div ref={listRef} className="flex min-h-0 flex-1 flex-col overflow-y-auto py-1">
        {body}
      </div>
    </div>
  );
}
