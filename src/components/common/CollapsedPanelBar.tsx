import { useEffect, useRef, type ComponentProps, type CSSProperties } from "react";
import { ChevronsLeft, ChevronsRight, Pin } from "lucide-react";
import { BAR_WIDTH, PANEL_FIT } from "../../lib/panelFit";
import { useT } from "../../state/languageStore";
import { useDismissOverlay, useFitStore, useFittedPanel } from "./FitArea";
import { ResizeHandle } from "./ResizeHandle";
import { explorerClass } from "./recipes";
import { LAYOUT_DEFAULTS, useLayoutStore, type LayoutKey } from "../../state/layoutStore";

/**
 * A side panel folded to a bar: the full height, 28px wide, the whole of it one button that unfolds
 * the panel. What a panel shows after its seam was dragged well past the minimum (see
 * `ResizeHandle`'s `collapseBeyond`) — the room goes to the content beside it, and the panel is one
 * click away (user, 2026-11-19).
 */
export function CollapsedPanelBar({
  label,
  title,
  onExpand,
  tour,
  side = "left",
}: {
  /** The panel's name, written down the bar. */
  label: string;
  /** Accessible name of the button. */
  title: string;
  onExpand: () => void;
  /** The panel's `data-tour` anchor, kept on the bar so a tour step still finds it. */
  tour?: string;
  /** Which edge of its view the panel sits on: a right-hand panel's bar points left, and its border
   *  faces the content on its left. */
  side?: "left" | "right";
}) {
  const Chevrons = side === "right" ? ChevronsLeft : ChevronsRight;
  return (
    <button
      type="button"
      data-tour={tour}
      onClick={onExpand}
      aria-label={title}
      aria-expanded={false}
      className={`${explorerClass} ${side === "right" ? "border-l border-r-0" : ""} group flex h-full w-[28px] shrink-0 select-none flex-col items-center gap-3 overflow-hidden py-3 text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]`}
    >
      <Chevrons size={14} className="shrink-0 group-hover:text-[var(--cf-accent)]" />
      <span className="whitespace-nowrap text-[11px] font-medium tracking-wide [writing-mode:vertical-rl]">{label}</span>
    </button>
  );
}

/**
 * Folding for a side panel whose width is a `LayoutKey`: whether it is folded, how wide it is, and
 * the moves.
 *
 * Folded has two reasons and one look. The user shut it (stored, `collapsedPanels`), or the app it is
 * in has no room for it now (`FitArea`, never stored). In the first case the bar puts it back beside
 * the content at its suggested width (`LAYOUT_DEFAULTS`, not at whatever narrow width it was being
 * dragged through when it folded); in the second there is nowhere to put it back, so it opens over
 * the content until Escape or a press outside.
 *
 * `present`: for a panel that is not always there (a details pane), so it is only counted while it is.
 * `shown`: what the user last asked that panel to show. A new value opens it over the content when it
 * does not fit beside it — asking for details and getting a folded bar would read as nothing happening.
 */
export function useCollapsiblePanel(key: LayoutKey, present = true, shown?: string | number | boolean | null) {
  const store = useFitStore();
  const shut = useLayoutStore((s) => s.collapsedPanels.includes(key));
  const want = useLayoutStore((s) => s.sizes[key]);
  const setPanelCollapsed = useLayoutStore((s) => s.setPanelCollapsed);
  const setPanelPinned = useLayoutStore((s) => s.setPanelPinned);
  const setSize = useLayoutStore((s) => s.setSize);
  const commitSize = useLayoutStore((s) => s.commitSize);
  const rule = PANEL_FIT[key] ?? { min: 200, side: "left" as const };
  const fitted = useFittedPanel(key, { want, min: rule.min, side: rule.side, shut, present });
  const overlay = present && !shut && fitted.open;
  useDismissOverlay(store, key, overlay, () => store?.setOpen(null));

  const lastShown = useRef<typeof shown>(undefined);
  useEffect(() => {
    if (lastShown.current === shown) return;
    lastShown.current = shown;
    if (shown && !shut && store?.result.folded.includes(key)) store.setOpen(key);
  }, [shown, shut, store, key]);

  const room = store?.width || want;
  const overlayWidth = Math.round(Math.min(Math.max(want, 280), Math.max(240, room * 0.85)));
  const width = overlay ? overlayWidth : fitted.width;
  // Over the content without leaving the row: the negative margin gives back all but the bar's own
  // width, so what is beside it does not move when the panel opens.
  const lap = -(overlayWidth - BAR_WIDTH);
  const style: CSSProperties = overlay
    ? {
        width,
        flexShrink: 0,
        position: "relative",
        zIndex: 30,
        background: "var(--cf-surface-solid, var(--cf-surface))",
        boxShadow: "var(--cf-shadow)",
        ...(rule.side === "right" ? { marginLeft: lap } : { marginRight: lap }),
      }
    : { width };
  return {
    collapsed: shut || (fitted.folded && !overlay),
    /** Open over the content because it does not fit beside it. */
    overlay,
    width,
    side: rule.side,
    /** Spread onto the panel's own element. */
    panelProps: { style, "data-fit-panel": key },
    /** Spread onto the panel's `ResizeHandle`: dragged 80px past the minimum, it folds. */
    handleProps: { collapseBeyond: 80, onCollapse: () => setPanelCollapsed(key, true) },
    expand: () => {
      if (shut) {
        setSize(key, LAYOUT_DEFAULTS[key]);
        commitSize(key, LAYOUT_DEFAULTS[key]);
        setPanelCollapsed(key, false);
      }
      // After the panel is counted again: whether it fits is known only then.
      if (shut) requestAnimationFrame(() => store?.result.folded.includes(key) && store.setOpen(key));
      else store?.setOpen(key);
    },
    /** Puts away what is open over the content. */
    close: () => store?.setOpen(null),
    pin: () => setPanelPinned(key, true),
  };
}

export type PanelFold = ReturnType<typeof useCollapsiblePanel>;

/**
 * The seam of a foldable panel: its `ResizeHandle` while it is beside the content; while it is open
 * over it, a tab on its edge to keep it beside — the content's other panels give way instead.
 */
export function PanelSeam({ fold, ...handle }: { fold: PanelFold } & ComponentProps<typeof ResizeHandle>) {
  const t = useT();
  if (!fold.overlay) return <ResizeHandle {...fold.handleProps} {...handle} />;
  const right = fold.side === "right";
  return (
    <span className="relative z-[31] w-0 shrink-0" data-fit-panel={fold.panelProps["data-fit-panel"]}>
      <button
        type="button"
        onClick={fold.pin}
        aria-label={t("layout.keepBeside")}
        title={t("layout.keepBeside")}
        style={right ? { right: fold.width - BAR_WIDTH } : { left: fold.width - BAR_WIDTH }}
        className={`absolute top-2 flex h-7 w-6 items-center justify-center border border-[var(--cf-border)] bg-[var(--cf-surface-solid,var(--cf-surface))] text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)] ${
          right ? "rounded-l-md border-r-0" : "rounded-r-md border-l-0"
        }`}
      >
        <Pin size={13} />
      </button>
    </span>
  );
}
