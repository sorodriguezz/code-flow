import type { RefObject } from "react";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { isTypingTarget } from "../../lib/keys";

/**
 * ⌘Enter approves and ⌘⌫ rejects, on whatever is waiting for a yes or a no and holds the focus — a
 * run's gate, a row of the «Te necesitan» inbox. The element declares `agents.approval`
 * (`data-shortcut-scope`), which is what puts these keys in front of the screen's own.
 *
 * `pick` reads which decision the focus is in, for a list of them (the inbox); a single card answers
 * the same one every time. ⌘⌫ in a comment box that has text is the box's (delete to the line's
 * start, or a word on Windows): it rejects only from an empty box or a button.
 */
export function useApprovalKeys(
  root: RefObject<HTMLElement | null>,
  pick: (target: Element) => { approve?: () => void; reject?: () => void } | null,
  enabled = true,
): void {
  const decision = (event: KeyboardEvent) => {
    const element = root.current;
    const target = event.target instanceof Element ? event.target : null;
    if (!element || !target || !element.contains(target)) return null;
    return pick(target);
  };
  useShortcutHandlers(
    {
      "agents.approve": (event) => {
        const approve = decision(event)?.approve;
        if (!approve) return false;
        approve();
      },
      "agents.reject": (event) => {
        const reject = decision(event)?.reject;
        if (!reject) return false;
        const target = event.target;
        if (isTypingTarget(target) && target instanceof HTMLInputElement && target.value !== "") return false;
        if (isTypingTarget(target) && target instanceof HTMLTextAreaElement && target.value !== "") return false;
        reject();
      },
    },
    { root, enabled },
  );
}
