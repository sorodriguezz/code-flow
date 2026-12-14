import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useT } from "../../state/languageStore";

/**
 * A list that scrolls without a scrollbar, and says so where there is more.
 *
 * For a narrow popover whose rows are laid out to its edges: a scrollbar that appears once the list
 * outgrows the panel takes its width from the rows, and the panel looked bent the moment it showed
 * (user report, 2026-12-14, the notifications panel). Here the rows keep their width always; what
 * says "there is more" is a fade at the edge that has more and, at the bottom, a small button that
 * moves the list down by most of a screen. The wheel, the trackpad and the keyboard scroll it as
 * before.
 *
 * `className` goes on the scroller itself (`pb-1`, a max height); the wrapper takes the flex room.
 */
export function ScrollMore({ children, className = "" }: { children: ReactNode; className?: string }) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const [above, setAbove] = useState(false);
  const [below, setBelow] = useState(false);

  const measure = useCallback(() => {
    const el = box.current;
    if (!el) return;
    setAbove(el.scrollTop > 2);
    setBelow(el.scrollTop + el.clientHeight < el.scrollHeight - 2);
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    measure();
    // The list grows and shrinks under it (a row arrives, a group folds): measured again then too.
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const child of Array.from(el.children)) observer.observe(child);
    const mutations = new MutationObserver(() => {
      for (const child of Array.from(el.children)) observer.observe(child);
      measure();
    });
    mutations.observe(el, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      mutations.disconnect();
    };
  }, [measure]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={box} onScroll={measure} className={`cf-no-scrollbar min-h-0 flex-1 overflow-y-auto ${className}`}>
        {children}
      </div>
      <div
        aria-hidden
        className={`pointer-events-none absolute inset-x-0 top-0 h-5 bg-gradient-to-b from-[var(--cf-surface-raised)] to-transparent transition-opacity duration-200 ${above ? "opacity-100" : "opacity-0"}`}
      />
      <div
        aria-hidden
        className={`pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[var(--cf-surface-raised)] to-transparent transition-opacity duration-200 ${below ? "opacity-100" : "opacity-0"}`}
      />
      <button
        type="button"
        tabIndex={below ? 0 : -1}
        aria-hidden={!below}
        aria-label={t("common.scrollMore")}
        title={t("common.scrollMore")}
        onClick={() => {
          const el = box.current;
          if (el) el.scrollBy({ top: el.clientHeight * 0.8, behavior: "smooth" });
        }}
        className={`absolute bottom-1.5 left-1/2 flex h-6 w-6 -translate-x-1/2 items-center justify-center rounded-full border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] text-[var(--cf-text-muted)] shadow-[var(--cf-shadow)] transition-[opacity,transform] duration-200 hover:text-[var(--cf-text)] ${
          below ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-1 opacity-0"
        }`}
      >
        <ChevronDown size={14} />
      </button>
    </div>
  );
}
