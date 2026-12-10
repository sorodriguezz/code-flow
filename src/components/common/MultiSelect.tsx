import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { scrollMoves } from "../../lib/scrollMoves";

export interface MultiSelectOption {
  value: string;
  label: string;
}

const GAP = 4;
const EDGE = 8;
const MIN_WIDTH = 240;
/** Past this many options the menu offers its search box. */
const SEARCH_FROM = 6;
/** Chips shown on the closed trigger before the rest are counted. */
const MAX_CHIPS = 3;

/**
 * Several of a list, picked from a menu with a search box — the checkbox row it replaces grew one
 * box per item and wrapped across the form (user, 2026-12-09: "debería ser un selector múltiple con
 * búsqueda").
 *
 * Closed, it names what is picked as chips (the first few, then «+n»), or `emptyLabel` when nothing
 * is. Open, it is a portalled menu under the trigger (above when only that fits): a search box once
 * the list is long enough, a checkable row per option, and — when something is picked — a row that
 * clears the choice. Arrows move, Enter or Space toggles, Escape closes.
 */
export function MultiSelect({
  options,
  value,
  onChange,
  emptyLabel,
  clearLabel,
  searchPlaceholder,
  noMatchLabel,
  ariaLabel,
}: {
  options: MultiSelectOption[];
  value: string[];
  onChange: (values: string[]) => void;
  /** What the trigger says with nothing picked. */
  emptyLabel: string;
  /** The menu's row that unpicks everything. */
  clearLabel: string;
  searchPlaceholder: string;
  noMatchLabel: string;
  ariaLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
  }, []);

  const picked = useMemo(() => options.filter((option) => value.includes(option.value)), [options, value]);
  const shown = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return needle ? options.filter((option) => option.label.toLocaleLowerCase().includes(needle)) : options;
  }, [options, query]);
  const searchable = options.length >= SEARCH_FROM;

  const toggle = (option: MultiSelectOption) =>
    onChange(value.includes(option.value) ? value.filter((v) => v !== option.value) : [...value, option.value]);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const place = () => {
      const trigger = triggerRef.current;
      const menu = menuRef.current;
      if (!trigger || !menu) return;
      const rect = trigger.getBoundingClientRect();
      const width = Math.max(MIN_WIDTH, rect.width);
      const { height } = menu.getBoundingClientRect();
      const below = rect.bottom + GAP;
      const top = below + height <= window.innerHeight - EDGE ? below : Math.max(EDGE, rect.top - height - GAP);
      const left = Math.max(EDGE, Math.min(rect.left, window.innerWidth - width - EDGE));
      setPos((was) => (was && was.top === top && was.left === left && was.width === width ? was : { top, left, width }));
    };
    place();
    const menu = menuRef.current;
    if (!menu || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    return () => observer.disconnect();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    (searchRef.current ?? menuRef.current?.querySelector<HTMLElement>('[role="listbox"]'))?.focus();
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      close();
    };
    const onScroll = (event: Event) => {
      if (scrollMoves(event, triggerRef.current, [menuRef.current])) close();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, close]);

  useEffect(() => setActive(0), [query]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      triggerRef.current?.focus();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((at) => (shown.length === 0 ? 0 : (at + step + shown.length) % shown.length));
      return;
    }
    const isSpaceInSearch = event.key === " " && event.target === searchRef.current;
    if ((event.key === "Enter" || event.key === " ") && !isSpaceInSearch && shown[active]) {
      event.preventDefault();
      toggle(shown[active]);
    }
  };

  const extra = picked.length - MAX_CHIPS;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(event) => {
          if (!open && (event.key === "ArrowDown" || event.key === "Enter")) {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className="flex h-8 min-w-[180px] max-w-full items-center gap-1.5 rounded-md border border-[var(--cf-border)] bg-[var(--cf-field)] px-2 text-left text-[12px] text-[var(--cf-text)] hover:border-[var(--cf-border-strong,var(--cf-border))] focus-visible:border-[var(--cf-accent)] focus-visible:outline-none"
      >
        <span className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
          {picked.length === 0 ? (
            <span className="truncate text-[var(--cf-text-muted)]">{emptyLabel}</span>
          ) : (
            <>
              {picked.slice(0, MAX_CHIPS).map((option) => (
                <span key={option.value} className="max-w-[9rem] shrink-0 truncate rounded bg-[var(--cf-accent-soft)] px-1.5 py-px text-[11px] text-[var(--cf-text)]">
                  {option.label}
                </span>
              ))}
              {extra > 0 && <span className="shrink-0 text-[11px] text-[var(--cf-text-muted)]">+{extra}</span>}
            </>
          )}
        </span>
        <ChevronDown size={13} className="shrink-0 text-[var(--cf-text-muted)]" />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            onKeyDown={onKeyDown}
            style={{ top: pos?.top ?? 0, left: pos?.left ?? 0, width: pos?.width ?? MIN_WIDTH, visibility: pos ? "visible" : "hidden" }}
            className="fixed z-[9999] flex max-h-[min(360px,60vh)] flex-col overflow-hidden rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] shadow-[var(--cf-shadow)]"
          >
            {searchable && (
              <label className="flex shrink-0 items-center gap-1.5 border-b border-[var(--cf-border)] px-2.5 py-1.5">
                <Search size={12} className="shrink-0 text-[var(--cf-text-muted)]" />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={searchPlaceholder}
                  className="min-w-0 flex-1 bg-transparent text-[12px] text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-faint)]"
                />
              </label>
            )}
            <div role="listbox" aria-multiselectable="true" aria-label={ariaLabel} tabIndex={searchable ? -1 : 0} className="min-h-0 flex-1 overflow-y-auto py-1 outline-none">
              {shown.length === 0 && <p className="px-2.5 py-1.5 text-[12px] text-[var(--cf-text-muted)]">{noMatchLabel}</p>}
              {shown.map((option, index) => {
                const checked = value.includes(option.value);
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="option"
                    aria-selected={checked}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => toggle(option)}
                    className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[12px] text-[var(--cf-text)] ${index === active ? "bg-[var(--cf-hover)]" : ""}`}
                  >
                    <span
                      className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border ${
                        checked ? "border-[var(--cf-accent)] bg-[var(--cf-accent-fill)] text-[var(--cf-on-accent)]" : "border-[var(--cf-border)]"
                      }`}
                    >
                      {checked && <Check size={10} strokeWidth={3} />}
                    </span>
                    <span className="min-w-0 truncate">{option.label}</span>
                  </button>
                );
              })}
            </div>
            {picked.length > 0 && (
              <button
                type="button"
                onClick={() => onChange([])}
                className="flex shrink-0 items-center gap-1.5 border-t border-[var(--cf-border)] px-2.5 py-1.5 text-left text-[12px] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
              >
                <X size={12} className="shrink-0" />
                {clearLabel}
              </button>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
