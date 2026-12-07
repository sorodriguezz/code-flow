import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Search, icons, type LucideIcon } from "lucide-react";
import { iconName } from "../../lib/design/tree";
import { useT } from "../../state/languageStore";

/** How many icons the grid draws at once. Lucide has ~1,600: drawing them all on every keystroke
 *  costs more than it shows, and past a screenful the answer is a sharper search, not more rows. */
const SHOWN = 160;

/** `ChevronRight` → `chevron-right`, `Grid2x2` → `grid-2x-2`: the name a design stores, which
 *  `iconName` turns back into the same key. */
export function lucideSlug(key: string): string {
  // Split before every capital, not only after a lowercase letter: `UsbCPort` is `usb-c-port`.
  return key
    .replace(/(?!^)([A-Z])/g, "-$1")
    .replace(/([a-zA-Z])(\d)/g, "$1-$2")
    .toLowerCase();
}

const KEYS = Object.keys(icons);

/** Names containing the query, ignoring dashes and spaces; those that start with it first, then
 *  the shortest — "arrow" finds `Arrow*` before `CircleArrow*`. */
export function searchLucide(query: string): string[] {
  const q = query.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!q) return KEYS;
  const hits = KEYS.filter((k) => k.toLowerCase().includes(q));
  return hits.sort((a, b) => {
    const sa = a.toLowerCase().startsWith(q) ? 0 : 1;
    const sb = b.toLowerCase().startsWith(q) ? 0 : 1;
    return sa - sb || a.length - b.length || a.localeCompare(b);
  });
}

/**
 * The icon of an icon node, picked from a searchable grid rather than typed: nobody knows that the
 * magnifier is `search` and the cog is `settings` until they have seen the list (user, 2026-12-07).
 * Inline under the field instead of a popover, so it scrolls with the Inspector and never covers it.
 */
export function IconField({ label, value, onPick }: { label: string; value: unknown; onPick: (name: string) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const currentKey = value ? iconName(value) : null;
  const Current = currentKey ? (icons as Record<string, LucideIcon>)[currentKey] : undefined;
  const hits = useMemo(() => searchLucide(query), [query]);

  useEffect(() => {
    if (open) searchRef.current?.focus();
  }, [open]);

  const pick = (key: string) => {
    onPick(lucideSlug(key));
    setOpen(false);
    setQuery("");
  };

  return (
    <div className="col-span-2 grid min-w-0 gap-0.5">
      <span className="text-[10.5px] text-[var(--cf-text-muted)]">{label}</span>
      <button
        type="button"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen((o) => !o)}
        className={`flex h-[26px] min-w-0 items-center gap-1.5 rounded-md border bg-[var(--cf-field)] px-1.5 text-left text-[12px] text-[var(--cf-text)] ${
          open ? "border-[var(--cf-accent)]" : "border-[var(--cf-field-border)] hover:bg-[var(--cf-hover)]"
        }`}
      >
        {Current ? <Current size={14} className="shrink-0" /> : <span className="h-3.5 w-3.5 shrink-0 rounded-sm border border-dashed border-[var(--cf-text-faint)]" />}
        <span className={`min-w-0 flex-1 truncate ${Current ? "" : "text-[var(--cf-text-faint)]"}`}>
          {Current && currentKey ? lucideSlug(currentKey) : value ? String(value) : t("design.iconPick")}
        </span>
        <ChevronDown size={12} className={`shrink-0 text-[var(--cf-text-faint)] ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="mt-1 rounded-md border border-[var(--cf-border)] bg-[var(--cf-sunken)] p-1.5">
          <label className="flex h-[26px] items-center gap-1.5 rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-1.5 focus-within:border-[var(--cf-accent)]">
            <Search size={12} className="shrink-0 text-[var(--cf-text-faint)]" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setOpen(false);
                }
                if (e.key === "Enter" && hits[0]) pick(hits[0]);
              }}
              placeholder={t("design.iconSearch")}
              aria-label={t("design.iconSearch")}
              className="h-full w-full min-w-0 bg-transparent text-[12px] text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-faint)]"
            />
          </label>
          {hits.length === 0 ? (
            <p className="px-1 py-3 text-center text-[11px] text-[var(--cf-text-muted)]">{t("design.iconNone")}</p>
          ) : (
            <div role="listbox" aria-label={label} className="mt-1.5 grid max-h-[232px] grid-cols-[repeat(auto-fill,minmax(30px,1fr))] gap-0.5 overflow-y-auto">
              {hits.slice(0, SHOWN).map((key) => {
                const Icon = (icons as Record<string, LucideIcon>)[key];
                const selected = key === currentKey;
                return (
                  <button
                    key={key}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    title={lucideSlug(key)}
                    aria-label={lucideSlug(key)}
                    onClick={() => pick(key)}
                    className={`grid h-[30px] place-items-center rounded-md ${
                      selected
                        ? "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]"
                        : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
                    }`}
                  >
                    <Icon size={15} />
                  </button>
                );
              })}
            </div>
          )}
          {hits.length > SHOWN && (
            <p className="px-1 pt-1.5 text-[10.5px] text-[var(--cf-text-faint)]">{t("design.iconMore", { count: hits.length - SHOWN })}</p>
          )}
        </div>
      )}
    </div>
  );
}
