import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { scrollMoves } from "../../lib/scrollMoves";

const GAP = 6;
const EDGE = 8;

/**
 * The menu of a composer chip (permissions, sub-agents, answer length), the way the model chip's
 * is: portalled to `body` and placed `fixed` over its anchor — above it, unless only the space
 * below can hold it (or, when neither can, on the roomier side, scrolling inside) — and kept inside
 * the window by `EDGE`. Placed against the anchor as it stood on opening, so a pick that changes
 * the chip's label does not move it.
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
  const bodyRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const trigger = anchor.current;
    if (!trigger) return;
    // The anchor as it stood when the menu opened. A pick can change the chip's own label (and
    // so its width, and in a right-aligned row its left edge): following it made the menu jump
    // sideways at every pick. A resize or a scroll that moves the anchor closes the menu anyway.
    const rect = trigger.getBoundingClientRect();
    const left = Math.max(EDGE, Math.min(rect.left, window.innerWidth - width - EDGE));
    const roomAbove = rect.top - GAP - EDGE;
    const roomBelow = window.innerHeight - rect.bottom - GAP - EDGE;
    /** The side is chosen once, on the first measure, so a panel that grows never flips over. */
    let side: "above" | "below" | null = null;
    const place = () => {
      const menu = menuRef.current;
      const body = bodyRef.current;
      if (!menu || !body) return;
      const css = getComputedStyle(menu);
      const frame = ["paddingTop", "paddingBottom", "borderTopWidth", "borderBottomWidth"].reduce(
        (sum, key) => sum + (parseFloat(css[key as "paddingTop"]) || 0),
        0,
      );
      const natural = body.offsetHeight + frame;
      if (side === null) {
        side = natural <= roomAbove || (natural > roomBelow && roomAbove >= roomBelow) ? "above" : "below";
      }
      // Never taller than its side's room: a panel that does not fit scrolls inside instead of
      // sliding over its own chip and the status bar below it.
      const room = Math.max(0, side === "above" ? roomAbove : roomBelow);
      const height = Math.min(natural, room);
      const top = side === "above" ? rect.top - GAP - height : rect.bottom + GAP;
      setPos((was) => (was && was.top === top && was.left === left && was.maxHeight === room ? was : { top, left, maxHeight: room }));
    };
    place();
    const body = bodyRef.current;
    if (!body || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(body);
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
      style={{ top: pos?.top ?? 0, left: pos?.left ?? 0, width, maxHeight: pos?.maxHeight, visibility: pos ? "visible" : "hidden" }}
      className={`fixed z-[9999] overflow-y-auto border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] shadow-[var(--cf-shadow)] ${className ?? "rounded-lg py-1"}`}
    >
      <div ref={bodyRef}>{children}</div>
    </div>,
    document.body,
  );
}
