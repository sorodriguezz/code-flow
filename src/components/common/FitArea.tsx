import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { fitPanels, type FitPanel, type FitResult } from "../../lib/panelFit";
import { useLayoutStore } from "../../state/layoutStore";
import type { LayoutKey } from "../../state/layoutStore";

/**
 * The room one app has, measured on the app itself and never on the window: the same screen can be
 * alone on a laptop, in a small window of a 49-inch monitor or one of three side by side, and only
 * its own width says which.
 *
 * It does two things with it. The side panels inside (`useCollapsiblePanel`) ask it how wide to be
 * and whether they still fit, and its element carries the breakpoints it reaches (`data-fit="sm md"`)
 * for the `fit-*:` variants of `index.css` — what `md:` says about the window, about the app.
 */
const STEPS: readonly [string, number][] = [
  ["sm", 640],
  ["md", 768],
  ["lg", 1024],
  ["xl", 1280],
  ["2xl", 1536],
];

export function fitSteps(width: number): string {
  return STEPS.filter(([, from]) => width >= from).map(([name]) => name).join(" ");
}

const EMPTY: FitResult = { widths: {}, folded: [] };

export class FitStore {
  width = 0;
  result: FitResult = EMPTY;
  /** The folded panel opened over the content, if any. */
  open: LayoutKey | null = null;
  root: HTMLElement | null = null;
  private panels = new Map<LayoutKey, FitPanel>();
  private listeners = new Set<() => void>();

  constructor(private center: number) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  setWidth(width: number) {
    // A hidden view measures nothing: what it had is still right when it comes back.
    if (width <= 0 || width === this.width) return;
    this.width = width;
    this.solve();
    // Also when no panel moved: `useAreaAtLeast` asks about the width itself.
    this.emit();
  }

  setCenter(center: number) {
    if (center === this.center) return;
    this.center = center;
    this.solve();
  }

  put(key: LayoutKey, panel: FitPanel) {
    this.panels.set(key, panel);
    this.solve();
  }

  drop(key: LayoutKey) {
    if (!this.panels.delete(key)) return;
    if (this.open === key) this.open = null;
    this.solve();
  }

  setOpen(key: LayoutKey | null) {
    if (this.open === key) return;
    this.open = key;
    this.emit();
  }

  private solve() {
    if (this.width <= 0) return;
    const next = fitPanels(this.width, this.center, [...this.panels.values()]);
    // Open over the content only while it does not fit beside it.
    const open = this.open && next.folded.includes(this.open) ? this.open : null;
    if (open === this.open && same(this.result, next)) return;
    this.open = open;
    this.result = next;
    this.emit();
  }

  private emit() {
    for (const listener of [...this.listeners]) listener();
  }
}

function same(a: FitResult, b: FitResult): boolean {
  const keys = Object.keys(a.widths);
  return (
    a.folded.length === b.folded.length &&
    a.folded.every((id) => b.folded.includes(id)) &&
    keys.length === Object.keys(b.widths).length &&
    keys.every((key) => a.widths[key] === b.widths[key])
  );
}

const FitContext = createContext<FitStore | null>(null);
const idle = () => () => {};

export function useFitStore(): FitStore | null {
  return useContext(FitContext);
}

export function FitArea({ center, className, children }: { center: number; className?: string; children: ReactNode }) {
  const [store] = useState(() => new FitStore(center));
  const root = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    store.root = el;
    const measure = (width: number) => {
      if (width <= 0) return;
      const steps = fitSteps(width);
      if (el.dataset.fit !== steps) el.dataset.fit = steps;
      store.setWidth(Math.round(width));
    };
    measure(el.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => measure(entries[entries.length - 1].contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, [store]);
  useLayoutEffect(() => store.setCenter(center), [store, center]);

  return (
    <FitContext.Provider value={store}>
      <div ref={root} data-fit="" className={className ?? "h-full min-h-0"}>
        {children}
      </div>
    </FitContext.Provider>
  );
}

/** Whether the app has at least this much width — what a `matchMedia` on the window cannot say. Outside
 *  an area, the window's own width answers. */
export function useAreaAtLeast(width: number): boolean {
  const store = useFitStore();
  return useSyncExternalStore(store?.subscribe ?? idle, () => (store?.width || window.innerWidth) >= width, () => true);
}

/** What the area decided for one panel: its width beside the content, or folded and maybe open over it. */
export function useFittedPanel(
  key: LayoutKey,
  panel: { want: number; min: number; side: "left" | "right"; shut: boolean; present: boolean },
): { width: number; folded: boolean; open: boolean } {
  const store = useFitStore();
  const pinned = useLayoutStore((s) => s.pinnedPanels.indexOf(key));
  const { want, min, side, shut, present } = panel;
  useLayoutEffect(() => {
    if (!store || !present) return;
    store.put(key, { id: key, side, want, min, shut, pinned: pinned < 0 ? undefined : pinned });
  }, [store, key, want, min, side, shut, pinned, present]);
  useLayoutEffect(() => {
    if (!store || !present) return;
    return () => store.drop(key);
  }, [store, key, present]);

  const subscribe = store?.subscribe ?? idle;
  const result = useSyncExternalStore(subscribe, () => store?.result ?? EMPTY);
  const open = useSyncExternalStore(subscribe, () => store?.open === key);
  const folded = result.folded.includes(key);
  return { width: result.widths[key] ?? want, folded, open: folded && open };
}

/**
 * Puts away what is open over the content: Escape, or a press anywhere else in the same area. A
 * press outside the area — a menu or a dialog of the panel's own, drawn on the page — is not one.
 */
export function useDismissOverlay(store: FitStore | null, key: string, open: boolean, close: () => void) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open || !store) return;
    const inside = (target: EventTarget | null) => target instanceof Element && target.closest(`[data-fit-panel="${key}"],[data-fit-door="${key}"]`) !== null;
    const onPress = (event: PointerEvent) => {
      if (inside(event.target)) return;
      if (event.target instanceof Node && store.root?.contains(event.target)) closeRef.current();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const from = event.target;
      if (from instanceof Node && from !== document.body && !store.root?.contains(from)) return;
      closeRef.current();
    };
    window.addEventListener("pointerdown", onPress, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, store, key]);
}
