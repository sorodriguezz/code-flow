import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ChevronDown, Maximize2, MoveUpLeft, X, type LucideIcon } from "lucide-react";
import { iconButtonClass } from "../common/Button";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import { dragDivider, PANE_HEADER, trackParts, type PaneDivider, type PaneMode, type PaneRect } from "../../lib/panes";
import { repoTabsInOrder, railAppsInOrder } from "../../lib/positionalViews";
import { appByKey, appKey, windowForApp } from "../../lib/railApps";
import { beginEdgeResize } from "../../lib/useEdgeSlide";
import type { TranslationKey } from "../../lib/i18n/translations";
import { useT } from "../../state/languageStore";
import { paneTarget, usePanesStore } from "../../state/panesStore";
import { useUiStore, viewKeyOf } from "../../state/uiStore";
import { setPaneSlot } from "./ChromeSlot";
import { ALL_TABS } from "./TabBar";

/** An app's name and glyph from its key — a repository tab's or a rail app's. */
export function paneApp(key: string): { icon: LucideIcon; labelKey: TranslationKey } | null {
  return ALL_TABS.find((tab) => tab.id === key) ?? appByKey(key) ?? null;
}

/** Every app that can be put in a place: the repository's tabs, then the rail in the user's order. */
export function paneChoices(): string[] {
  return [...repoTabsInOrder(), ...railAppsInOrder().filter((app) => !windowForApp(app)).map(appKey)];
}

/** The list of apps, as a menu: the ones on screen are marked, and picking one swaps places. */
export function usePaneMenu(pick: (key: string) => void, exclude: readonly string[] = []) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const t = useT();
  const open = useCallback((anchor: HTMLElement) => {
    const box = anchor.getBoundingClientRect();
    setAt({ x: box.left, y: box.bottom + 4 });
  }, []);
  const repo = repoTabsInOrder().length;
  const items: MenuItem[] = at
    ? paneChoices().flatMap((key, index) => {
        const app = paneApp(key);
        if (!app || exclude.includes(key)) return [];
        return [{ label: t(app.labelKey), icon: app.icon, separated: index === repo, onClick: () => pick(key) }];
      })
    : [];
  const menu = at && <ContextMenu x={at.x} y={at.y} items={items} onClose={() => setAt(null)} />;
  return { open, menu };
}

/** The strip over each app when the window shows several: which one it is, and its place. */
export function PaneHeader({ paneKey, index, rect }: { paneKey: string; index: number; rect: PaneRect | undefined }) {
  const t = useT();
  const active = useUiStore((s) => viewKeyOf(s.activeView, s.apiWorkspace) === paneKey);
  const { changePane, removePane, makeMain, only, focusPane } = usePanesStore.getState();
  const { open, menu } = usePaneMenu((next) => changePane(paneKey, next), [paneKey]);
  const app = paneApp(paneKey);
  const { view } = paneTarget(paneKey);
  // Stable per view, or the slot would be let go and taken again on every render.
  const slot = useCallback((el: HTMLElement | null) => setPaneSlot(view, el), [view]);
  if (!app || !rect) return null;
  const Icon = app.icon;
  const name = t(app.labelKey);
  return (
    <div
      data-pane-header={paneKey}
      onPointerDown={() => focusPane(paneKey)}
      style={{ left: rect.x, top: rect.y, width: rect.w, height: PANE_HEADER }}
      className={`absolute flex items-center gap-1 border-b border-[var(--cf-border)] pl-1.5 pr-1 ${
        active ? "shadow-[inset_0_2px_0_var(--cf-accent-fill)]" : ""
      }`}
    >
      <button
        type="button"
        onClick={(event) => open(event.currentTarget)}
        title={t("layout.panes.change")}
        aria-haspopup="menu"
        className={`flex h-6 min-w-0 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[12.5px] font-medium hover:bg-[var(--cf-hover)] ${
          active ? "text-[var(--cf-text)]" : "text-[var(--cf-text-muted)]"
        }`}
      >
        <Icon size={13} className={active ? "text-[var(--cf-accent)]" : undefined} />
        <span className="truncate">{name}</span>
        <ChevronDown size={11} className="shrink-0 text-[var(--cf-text-muted)]" />
      </button>
      <span ref={slot} className="ml-1 flex min-w-0 flex-1 items-center gap-2 overflow-hidden" />
      {index > 0 && (
        <button type="button" onClick={() => makeMain(paneKey)} title={t("layout.panes.makeMain")} aria-label={t("layout.panes.makeMain")} className={iconButtonClass({ size: "xs" })}>
          <MoveUpLeft size={12} />
        </button>
      )}
      <button type="button" onClick={() => only(paneKey)} title={t("layout.panes.only")} aria-label={t("layout.panes.only")} className={iconButtonClass({ size: "xs" })}>
        <Maximize2 size={12} />
      </button>
      <button
        type="button"
        onClick={() => removePane(paneKey)}
        title={t("layout.panes.remove", { name })}
        aria-label={t("layout.panes.remove", { name })}
        className={iconButtonClass({ size: "xs" })}
      >
        <X size={13} />
      </button>
      {menu}
    </div>
  );
}

const KEY_STEP = 24;

/** The borders between the apps. */
export function PaneBorders({ mode, count, dividers }: { mode: PaneMode; count: number; dividers: PaneDivider[] }) {
  const t = useT();
  const drag = useRef<{ from: number; stop: () => void } | null>(null);
  const [held, setHeld] = useState<string | null>(null);

  const begin = (event: ReactPointerEvent<HTMLElement>, divider: PaneDivider, id: string) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const el = event.currentTarget;
    el.setPointerCapture(event.pointerId);
    const across = divider.axis === "x";
    const from = across ? event.clientX : event.clientY;
    const start = usePanesStore.getState().shares;
    const parts = trackParts(divider.track, mode, count);
    // Terminals and editors inside wait for the size it lands on, as with every other edge.
    const landed = beginEdgeResize();
    let frame = 0;
    let at = from;
    const move = (ev: PointerEvent) => {
      at = across ? ev.clientX : ev.clientY;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        usePanesStore.getState().setShares(dragDivider(start, mode, divider, parts, at - from), false);
      });
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", stop);
      el.removeEventListener("pointercancel", stop);
      drag.current = null;
      setHeld(null);
      usePanesStore.getState().setShares(dragDivider(start, mode, divider, parts, at - from), true);
      landed();
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", stop);
    el.addEventListener("pointercancel", stop);
    drag.current = { from, stop };
    setHeld(id);
  };

  const onKey = (event: KeyboardEvent, divider: PaneDivider) => {
    const back = divider.axis === "x" ? "ArrowLeft" : "ArrowUp";
    const forth = divider.axis === "x" ? "ArrowRight" : "ArrowDown";
    if (event.key !== back && event.key !== forth) return;
    event.preventDefault();
    const { shares, setShares } = usePanesStore.getState();
    setShares(dragDivider(shares, mode, divider, trackParts(divider.track, mode, count), event.key === forth ? KEY_STEP : -KEY_STEP), true);
  };

  return (
    <>
      {dividers.map((divider) => {
        const id = `${divider.track}:${divider.index}`;
        const { rect, axis } = divider;
        return (
          <div
            key={id}
            role="separator"
            tabIndex={0}
            aria-orientation={axis === "x" ? "vertical" : "horizontal"}
            aria-label={t("layout.panes.border")}
            onPointerDown={(event) => begin(event, divider, id)}
            onKeyDown={(event) => onKey(event, divider)}
            style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
            className={`group absolute z-10 flex touch-none items-center justify-center outline-none ${
              axis === "x" ? "cursor-col-resize" : "cursor-row-resize"
            }`}
          >
            <span
              aria-hidden
              className={`rounded-full transition-colors duration-100 group-hover:bg-[var(--cf-accent)] group-focus-visible:bg-[var(--cf-accent)] ${
                held === id ? "bg-[var(--cf-accent)]" : "bg-[var(--cf-border)]"
              } ${axis === "x" ? "h-full w-px group-hover:w-[3px]" : "h-px w-full group-hover:h-[3px]"}`}
            />
          </div>
        );
      })}
    </>
  );
}
