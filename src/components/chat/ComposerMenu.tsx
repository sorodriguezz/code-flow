import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { scrollMoves } from "../../lib/scrollMoves";

const GAP = 6;
const EDGE = 8;

/**
 * The menu of a composer chip (permissions, sub-agents, answer length), the way the model chip's
 * is: portalled to `body` and placed `fixed` over its anchor — above it, unless only the space
 * below can hold it — and kept inside the window by `EDGE`.
 *
 * Drawn inside the chip, it hung from the chip's left edge and ran off a narrow panel's right side,
 * and in see-through mode its acrylic had nothing to blur: a `backdrop-filter` nested in the
 * composer's own only sees that layer, so the transcript showed through it. At `body` it is a
 * floating panel like any other (`index.css`, "Floating panels").
 *
 * Closes on a click outside the anchor and the menu, Escape, a resize, and a scroll that moves the
 * anchor — not the menu's own scroll, nor a chat following its answer elsewhere.
 */
export function ComposerMenu({
  anchor,
  open,
  onClose,
  width,
  label,
  role = "menu",
  className,
  children,
}: {
  anchor: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  width: number;
  label?: string;
  /** `dialog` for a panel that holds a control of its own rather than a list of items. */
  role?: "menu" | "dialog";
  /** The panel's own look, in place of the plain menu's (padding, corners, entrance). */
  className?: string;
  children: ReactNode;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const place = () => {
      const trigger = anchor.current;
      const menu = menuRef.current;
      if (!trigger || !menu) return;
      const rect = trigger.getBoundingClientRect();
      const { height } = menu.getBoundingClientRect();
      const above = rect.top - height - GAP;
      const top = above >= EDGE ? above : Math.min(rect.bottom + GAP, window.innerHeight - height - EDGE);
      const left = Math.max(EDGE, Math.min(rect.left, window.innerWidth - width - EDGE));
      setPos((was) => (was && was.top === top && was.left === left ? was : { top, left }));
    };
    place();
    const menu = menuRef.current;
    if (!menu || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    return () => observer.disconnect();
  }, [open, anchor, width]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (anchor.current?.contains(target) || menuRef.current?.contains(target)) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const onScroll = (event: Event) => {
      if (scrollMoves(event, anchor.current, [menuRef.current])) onClose();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onClose);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, anchor, onClose]);

  if (!open) return null;
  return createPortal(
    <div
      ref={menuRef}
      role={role}
      aria-label={label}
      style={{ top: pos?.top ?? 0, left: pos?.left ?? 0, width, visibility: pos ? "visible" : "hidden" }}
      className={`fixed z-[9999] max-h-[70vh] overflow-y-auto border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] shadow-[var(--cf-shadow)] ${className ?? "rounded-lg py-1"}`}
    >
      {children}
    </div>,
    document.body,
  );
}
