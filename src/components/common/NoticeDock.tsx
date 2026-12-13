/**
 * Where a stack of floating notices is drawn — the toasts (messages, errors) and the bell's popups —
 * following Ajustes › Notificaciones (`noticePositionStore`), each kind at its own spot.
 *
 * Every spot is one fixed column on the body, made on first use and shared: two kinds sent to the
 * same spot are laid out one after the other instead of over each other — the bell's cards nearest
 * the edge (user, 2026-12-12, from the mockup): they stay longer and an approval must not move, while
 * the toasts come and go on the outside without making the column jump. Hanging from the top the
 * column runs the other way round, so the newest card is still the one nearest the edge.
 */

import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  placementOf,
  useNoticePositionStore,
  type NoticeAlign,
  type NoticeEdge,
  type NoticeKind,
} from "../../state/noticePositionStore";

/**
 * Above the status bar at the bottom, below the title bar at the top, 12px in from the side — plus
 * the user's «Distancia del borde» (`--cf-notice-offset`) and «Separación» (`--cf-notice-stack-gap`),
 * both set on the document by `noticeAppearanceStore`.
 */
const EDGE_PX: Record<NoticeEdge, number> = { top: 48, bottom: 40 };
const SIDE_PX = 12;
const ALIGN_CLASS: Record<NoticeAlign, string> = {
  left: "items-start",
  center: "left-1/2 -translate-x-1/2 items-center",
  right: "items-end",
};
const GAP = "var(--cf-notice-stack-gap, 12px)";
const ITEMS_CLASS: Record<NoticeAlign, string> = { left: "items-start", center: "items-center", right: "items-end" };

function dockFor(edge: NoticeEdge, align: NoticeAlign): HTMLElement {
  const id = `cf-notice-dock-${edge}-${align}`;
  let dock = document.getElementById(id);
  if (!dock) {
    dock = document.createElement("div");
    dock.id = id;
    dock.className = `pointer-events-none fixed z-50 flex flex-col ${ALIGN_CLASS[align]}`;
    dock.style.setProperty(edge, `max(4px, calc(${EDGE_PX[edge]}px + var(--cf-notice-offset, 0px)))`);
    if (align !== "center") dock.style.setProperty(align, `max(4px, calc(${SIDE_PX}px + var(--cf-notice-offset, 0px)))`);
    dock.style.gap = GAP;
    document.body.appendChild(dock);
  }
  return dock;
}

/** The placement a kind of notice draws its cards for. */
export function useNoticePlacement(kind: NoticeKind) {
  const spot = useNoticePositionStore((s) => s.spots[kind]);
  return placementOf(spot);
}

export function NoticeStack({
  kind,
  placement,
  children,
}: {
  kind: NoticeKind;
  placement: { edge: NoticeEdge; align: NoticeAlign };
  children: ReactNode;
}) {
  const { edge, align } = placement;
  const nearest = kind === "popups";
  // Bottom: the column ends at the edge, so the nearest stack goes last; top: it starts there.
  const order = edge === "bottom" ? (nearest ? 2 : 1) : nearest ? 1 : 2;
  return createPortal(
    <div style={{ order, gap: GAP }} className={`flex ${edge === "top" ? "flex-col-reverse" : "flex-col"} ${ITEMS_CLASS[align]}`}>
      {children}
    </div>,
    dockFor(edge, align),
  );
}
