import { useEffect, useRef, type RefObject } from "react";

/** The rect of the button a menu hangs from. */
interface TriggerRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** How recent a click has to be for a menu that just mounted to be its doing. */
const OPENED_BY_CLICK_MS = 250;

let lastClick: { button: Element; at: number } | null = null;

// Which button was clicked last, so a menu can tell what opened it without every caller passing it.
// A right-click forgets it: a context menu opened over a button does not belong to that button.
if (typeof document !== "undefined") {
  document.addEventListener(
    "click",
    (event) => {
      const button = event.target instanceof Element ? event.target.closest("button, [role='button']") : null;
      lastClick = button ? { button, at: performance.now() } : null;
    },
    true,
  );
  document.addEventListener("contextmenu", () => (lastClick = null), true);
}

/** Swallows the click that completes the current press, before it reaches the trigger. */
function swallowClick() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = () => {
    clearTimeout(timer);
    document.removeEventListener("click", swallow, true);
    document.removeEventListener("pointerup", released, true);
    document.removeEventListener("pointercancel", released, true);
    document.removeEventListener("pointerdown", done, true);
  };
  const swallow = (click: MouseEvent) => {
    click.preventDefault();
    click.stopPropagation();
    done();
  };
  // A press released elsewhere never clicks the trigger: the guard goes with the press.
  const released = () => {
    timer = setTimeout(done, 100);
  };
  document.addEventListener("click", swallow, true);
  document.addEventListener("pointerup", released, true);
  document.addEventListener("pointercancel", released, true);
  // Added on the next turn: the press being handled now must not count as the next one.
  setTimeout(() => document.addEventListener("pointerdown", done, { capture: true, once: true }), 0);
}

/**
 * A second press on the button that opened a menu closes it, and it stays closed.
 *
 * The press outside closes the menu on `pointerdown`, and the `click` that follows lands on the
 * trigger, whose handler would open it again.
 *
 * **Call it before `useDismissOnOutside`.** Both listen for the same press on `document`, and
 * dismissing unmounts the menu before the next listener runs: registered second, this one was
 * already gone when its turn came, and the button never closed its menu.
 */
export function useTriggerCloses(panels: RefObject<HTMLElement | null>[], anchor?: TriggerRect): void {
  const triggerRef = useRef<Element | null>(null);

  useEffect(() => {
    triggerRef.current =
      lastClick && performance.now() - lastClick.at < OPENED_BY_CLICK_MS ? lastClick.button : null;
  }, []);

  useEffect(() => {
    const onPress = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target as Node;
      if (panels.some((panel) => panel.current?.contains(target))) return;
      const { clientX: x, clientY: y } = event;
      const onAnchor =
        !!anchor && x >= anchor.left && x <= anchor.right && y >= anchor.top && y <= anchor.bottom;
      if (onAnchor || triggerRef.current?.contains(target)) swallowClick();
    };
    document.addEventListener("pointerdown", onPress, true);
    return () => document.removeEventListener("pointerdown", onPress, true);
    // The refs are stable for the life of the component.
  }, [anchor?.left, anchor?.right, anchor?.top, anchor?.bottom]); // eslint-disable-line react-hooks/exhaustive-deps
}
