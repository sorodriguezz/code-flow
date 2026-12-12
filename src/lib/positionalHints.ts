import { useSyncExternalStore } from "react";
import type { ApiWorkspace, MainView } from "../state/uiStore";
import { bindingFor, type BindingOverrides } from "../state/shortcutsStore";
import { bindingKeycapGroups, chordLabel, splitChord } from "./keys";
import { isMac } from "./platform";
import type { ShortcutId } from "./shortcuts";
import type { Binding } from "./shortcutTypes";

/**
 * What the tab strip and the rail print for "the key that gets you here" since 3.0.13, when views
 * stopped having a key each and started being reached by position (`lib/positionalViews`).
 *
 * The view's own command first: a user who gave Notas a key of its own sees that key. Otherwise
 * `tab.N` for the Nth repository tab and `rail.N` for the Nth app on the rail — under whatever keys
 * the user gave those. Past the ninth there is no positional key, and `null` says so.
 */
export function positionalBinding(
  own: ShortcutId | null,
  kind: "tab" | "rail",
  position: number,
  overrides: BindingOverrides,
): Binding | null {
  const mine = own ? bindingFor(own, overrides) : null;
  if (mine) return mine;
  if (position < 1 || position > 9) return null;
  return bindingFor(`${kind}.${position}` as ShortcutId, overrides);
}

/** The view command behind a tab or a rail app — `null` where the app has none. */
export function viewCommandId(view: MainView, workspace?: ApiWorkspace): ShortcutId | null {
  if (view === "api") return workspace === "database" ? "view.database" : "view.api";
  const known: Partial<Record<MainView, ShortcutId>> = {
    graph: "view.graph",
    changes: "view.changes",
    editor: "view.editor",
    pipelines: "view.pipelines",
    reviewer: "view.reviewer",
    codemap: "view.codemap",
    env: "view.env",
    agents: "view.agents",
    stories: "view.stories",
    remote: "view.remote",
    notes: "view.notes",
    diagrams: "view.diagrams",
    vault: "view.vault",
    chat: "view.chat",
    flows: "view.flows",
    architecture: "view.architecture",
    design: "view.design",
  };
  return known[view] ?? null;
}

/**
 * The short label drawn on a tab while its modifier is held: the base key alone when the binding is
 * exactly "the held modifiers + one key" (⌘ held → `3`), the whole binding otherwise — a key the
 * user moved somewhere else still says where it went.
 */
export function heldBadge(binding: Binding, held: HeldHint): string {
  const groups = bindingKeycapGroups(binding);
  if (groups.length === 1) {
    const { modifiers } = splitChord(binding);
    const want = held === "tabs" ? ["Mod"] : isMac() ? ["Mod", "Alt"] : ["Alt"];
    if (modifiers.length === want.length && want.every((m) => modifiers.includes(m))) {
      return groups[0][groups[0].length - 1];
    }
  }
  return chordLabel(binding);
}

/**
 * Which numbers are on show: the tabs' while the primary modifier alone is held (⌘ on the Mac, Ctrl
 * elsewhere), the rail's while ⌘⌥ is (Alt alone on Windows) — after `HOLD_MS`, so a quick ⌘C never
 * flashes them. Any other key pressed while holding hides them until the modifiers are let go: the
 * user already knew what to press.
 */
export type HeldHint = "tabs" | "rail" | null;

export const HOLD_MS = 300;

let shown: HeldHint = null;
let pendingFor: HeldHint = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let suppressed = false;
const listeners = new Set<() => void>();
let detach: (() => void) | null = null;

function publish(next: HeldHint) {
  if (shown === next) return;
  shown = next;
  for (const listener of listeners) listener();
}

function clearTimer() {
  if (timer) clearTimeout(timer);
  timer = null;
  pendingFor = null;
}

/** The hint a set of held modifiers asks for, by itself — see `HeldHint`. */
export function hintFor(state: { metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }, mac: boolean): HeldHint {
  if (state.shiftKey) return null;
  if (mac) {
    if (!state.metaKey || state.ctrlKey) return null;
    return state.altKey ? "rail" : "tabs";
  }
  if (state.metaKey) return null;
  if (state.ctrlKey && !state.altKey) return "tabs";
  if (state.altKey && !state.ctrlKey) return "rail";
  return null;
}

const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "Shift", "AltGraph", "OS"]);

function onKey(event: KeyboardEvent) {
  const isModifier = MODIFIER_KEYS.has(event.key);
  const none = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
  if (event.type === "keydown" && !isModifier) {
    // A real key: the user knew. Hidden until every modifier is let go.
    suppressed = true;
    clearTimer();
    publish(null);
    return;
  }
  if (none) {
    suppressed = false;
    clearTimer();
    publish(null);
    return;
  }
  if (suppressed) return;
  const want = hintFor(event, isMac());
  if (want === null) {
    clearTimer();
    publish(null);
    return;
  }
  if (shown !== null) {
    // Already showing one set (⌘ held, then ⌥ added): the other follows at once.
    clearTimer();
    publish(want);
    return;
  }
  if (pendingFor === want) return;
  clearTimer();
  pendingFor = want;
  timer = setTimeout(() => {
    timer = null;
    pendingFor = null;
    publish(want);
  }, HOLD_MS);
}

function reset() {
  suppressed = false;
  clearTimer();
  publish(null);
}

function attach() {
  if (detach || typeof window === "undefined") return;
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keyup", onKey, true);
  window.addEventListener("blur", reset);
  window.addEventListener("mousedown", reset, true);
  document.addEventListener("visibilitychange", reset);
  detach = () => {
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("keyup", onKey, true);
    window.removeEventListener("blur", reset);
    window.removeEventListener("mousedown", reset, true);
    document.removeEventListener("visibilitychange", reset);
    detach = null;
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  attach();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      detach?.();
      reset();
    }
  };
}

/** Which set of position numbers is on show right now — see `HeldHint`. */
export function useHeldHint(): HeldHint {
  return useSyncExternalStore(subscribe, () => shown, () => null);
}
