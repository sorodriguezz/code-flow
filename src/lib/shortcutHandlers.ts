import { useEffect, useRef, type RefObject } from "react";
import type { ShortcutHandler } from "./shortcutTypes";
import type { ShortcutId } from "./shortcuts";

/**
 * What components have said they do for a command — the other half of the registry.
 *
 * The catalog (`lib/shortcutCatalog`) says *which keys* a command has and *where* it is live; this
 * says *what it does*, from the component that can actually do it. That split is the fix for the
 * sixty hand-written `keydown` listeners this replaced: each one compared its own keys (`metaKey ||
 * ctrlKey`, `e.key === "k"`) and so could neither be rebound, nor listed, nor be told apart from the
 * listener next door that wanted the same keys.
 */
interface Entry {
  handler: { current: ShortcutHandler };
  /** The element the handler belongs to, when it belongs to one. */
  root: RefObject<Element | null> | null;
  order: number;
}

const entries = new Map<string, Entry[]>();
let order = 0;

/** Registers a handler; returns the function that takes it off again. */
export function registerShortcutHandler(
  id: ShortcutId,
  handler: { current: ShortcutHandler },
  root: RefObject<Element | null> | null = null,
): () => void {
  const entry: Entry = { handler, root, order: order++ };
  const list = entries.get(id) ?? [];
  list.push(entry);
  entries.set(id, list);
  return () => {
    const now = entries.get(id);
    if (!now) return;
    const at = now.indexOf(entry);
    if (at !== -1) now.splice(at, 1);
    if (now.length === 0) entries.delete(id);
  };
}

function visible(element: Element): boolean {
  return element.isConnected && element.getClientRects().length > 0;
}

/**
 * The handlers for a command, in the order they are asked.
 *
 * 1. Handlers whose element holds the focus, innermost first — two data grids on screen both handle
 *    "copy as CSV", and the one the user is in is the one that means it.
 * 2. Handlers whose element is on screen but does not hold the focus, newest first — the focus
 *    on `<body>` after a click on empty space is still "in" the screen that is showing.
 * 3. Handlers with no element, newest first.
 *
 * A handler whose element is not on screen (an unmounted tab kept alive, a hidden panel) is not asked.
 */
export function handlersFor(id: string, target: EventTarget | null): ShortcutHandler[] {
  const list = entries.get(id);
  if (!list || list.length === 0) return [];
  const node = typeof Node !== "undefined" && target instanceof Node ? target : null;
  const containing: Entry[] = [];
  const shown: Entry[] = [];
  const free: Entry[] = [];
  for (const entry of list) {
    const element = entry.root?.current ?? null;
    if (!entry.root) free.push(entry);
    else if (!element) continue;
    else if (node && element.contains(node)) containing.push(entry);
    else if (visible(element)) shown.push(entry);
  }
  containing.sort((a, b) => {
    const ea = a.root?.current;
    const eb = b.root?.current;
    if (ea && eb && ea !== eb) {
      if (ea.contains(eb)) return 1;
      if (eb.contains(ea)) return -1;
    }
    return b.order - a.order;
  });
  shown.sort((a, b) => b.order - a.order);
  free.sort((a, b) => b.order - a.order);
  return [...containing, ...shown, ...free].map((entry) => entry.handler.current);
}

/** Whether any component has registered a handler for a command — for the "no command without a
 *  handler" check and for the cheat sheet's "available here" filter. */
export function hasShortcutHandler(id: string): boolean {
  return (entries.get(id)?.length ?? 0) > 0;
}

/**
 * Says what a component does for some commands, while it is mounted.
 *
 * ```tsx
 * const root = useRef<HTMLDivElement>(null);
 * useShortcutHandlers({ "notes.new": () => createNote(), "notes.find": () => focusSearch() }, { root });
 * return <div ref={root} data-shortcut-scope="notes">…</div>;
 * ```
 *
 * The handlers may change on every render — the latest ones are called, and nothing is
 * re-registered for it. Return `false` from one to decline the key ("no row selected"), which lets
 * the next handler, and then the next command on the same keys, have it.
 *
 * `root` ties the handlers to an element: they are preferred while the focus is inside it and not
 * asked at all while it is off screen. `enabled: false` takes them all off.
 */
export function useShortcutHandlers(
  handlers: Partial<Record<ShortcutId, ShortcutHandler>>,
  options: { root?: RefObject<Element | null>; enabled?: boolean } = {},
): void {
  const latest = useRef(handlers);
  latest.current = handlers;
  const ids = Object.keys(handlers).sort().join("|");
  const enabled = options.enabled ?? true;
  const root = options.root ?? null;

  useEffect(() => {
    if (!enabled || !ids) return;
    const disposers = ids.split("|").map((id) =>
      registerShortcutHandler(
        id as ShortcutId,
        {
          get current(): ShortcutHandler {
            return (event) => {
              const handler = latest.current[id as ShortcutId];
              // Dropped from the map since the last registration: not this component's key any more.
              return handler ? handler(event) : false;
            };
          },
        },
        root,
      ),
    );
    return () => disposers.forEach((dispose) => dispose());
  }, [ids, enabled, root]);
}
