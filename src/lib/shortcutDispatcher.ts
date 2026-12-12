import { create } from "zustand";
import { loader } from "@monaco-editor/react";
import type { editor as MonacoEditor } from "monaco-editor";
import { SHORTCUT_BY_ID, SHORTCUT_COMMANDS, type ShortcutCommand, type ShortcutId } from "./shortcuts";
import { bindingsFor, type BindingOverrides } from "../state/shortcutsStore";
import { bindingChords, eventToChords, fightsText, isTypingTarget } from "./keys";
import type { Binding, Chord } from "./shortcutTypes";
import { scopeChain, shortcutAnchor, type ScopeChain } from "./shortcutScopes";
import { handlersFor } from "./shortcutHandlers";
import { shortcutBlockedByDialog, topLayer } from "./useFocusTrap";
import { trackShortcut } from "./usageTracker";

/** One key a command is bound to, split into its keystrokes. */
export interface ActiveBinding {
  id: ShortcutId;
  binding: Binding;
  chords: Chord[];
  command: ShortcutCommand;
}

/** Every binding in effect, in catalog order. Rebuilt when the overrides change. */
export function buildBindingTable(overrides: BindingOverrides, only?: ReadonlySet<string>): ActiveBinding[] {
  const table: ActiveBinding[] = [];
  for (const command of SHORTCUT_COMMANDS) {
    if (command.informational) continue;
    if (only && !only.has(command.id)) continue;
    for (const binding of bindingsFor(command.id, overrides)) {
      const chords = bindingChords(binding);
      if (chords.length > 0) table.push({ id: command.id, binding, chords, command });
    }
  }
  return table;
}

/** The scopes under which the typing guard stands down: in Monaco and in xterm every key is the
 *  component's, and a ⌥ chord there is a command, not a glyph. */
function ownsTyping(scope: string): boolean {
  return scope === "code" || scope.startsWith("code.") || scope === "terminal" || scope.startsWith("terminal.");
}

/** A continuation a pending sequence can take — what the overlay lists. */
export interface SequenceOption {
  /** The rest of the binding after the keys already pressed (`P`, or `Mod+K Mod+S` for longer). */
  rest: Chord[];
  id: ShortcutId;
}

interface SequenceState {
  /** The keys pressed so far, or `null` when no sequence is in progress. */
  pending: Chord[] | null;
  options: SequenceOption[];
  set: (pending: Chord[] | null, options?: SequenceOption[]) => void;
}

/** A sequence in progress, for `ShortcutSequenceOverlay`. */
export const useShortcutSequenceStore = create<SequenceState>((set) => ({
  pending: null,
  options: [],
  set: (pending, options = []) => set({ pending, options }),
}));

/** Cancels a sequence in progress, if any — a click elsewhere, the window losing focus. */
export function cancelShortcutSequence(): void {
  if (useShortcutSequenceStore.getState().pending) useShortcutSequenceStore.getState().set(null);
}

/** The Monaco editor an event landed in, if any. */
function editorAt(target: EventTarget | null): MonacoEditor.ICodeEditor | null {
  if (typeof Node === "undefined" || !(target instanceof Node)) return null;
  const monaco = loader.__getMonacoInstance();
  if (!monaco) return null;
  return (
    monaco.editor.getEditors().find((candidate: MonacoEditor.ICodeEditor) => candidate.getDomNode()?.contains(target)) ??
    null
  );
}

/**
 * Runs one command for one keystroke. Answers whether something acted on it.
 *
 * The order: the handlers components registered (`useShortcutHandlers`), then — for a command with a
 * `monacoCommand` and the focus in an editor that has that action — the editor, then the catalog's
 * own `run`. Anything along the way may decline with `false`.
 */
export function runShortcut(command: ShortcutCommand, event: KeyboardEvent): boolean {
  for (const handler of handlersFor(command.id, shortcutAnchor(event.target))) {
    if (handler(event) !== false) return true;
  }
  if (command.monacoCommand) {
    const editor = editorAt(event.target);
    if (editor) {
      // Our own actions (`cf-…`) exist only on the editors that registered them — the Editor's panes.
      // In an editor without the action, triggering it would do nothing and swallow the key, so it
      // goes on to the next command instead (⌘S in the SQL console is the console's own save).
      const ours = command.monacoCommand.startsWith("cf-");
      if (!ours || editor.getAction(command.monacoCommand)) {
        editor.trigger("cf-shortcut", command.monacoCommand, null);
        return true;
      }
    }
  }
  if (command.run) return command.run(event) !== false;
  return false;
}

/**
 * Whether a command may run behind the dialog on top. A dialog's own keys — a command whose scope is
 * declared inside the dialog — are its business; anything else waits unless the dialog names it as
 * an owner (`data-shortcut-owner`).
 */
function blockedByDialog(binding: ActiveBinding, chain: ScopeChain, event: KeyboardEvent, rank: number): boolean {
  if (!shortcutBlockedByDialog(binding.id)) return false;
  const top = topLayer();
  const inside = !!top && typeof Node !== "undefined" && event.target instanceof Node && top.contains(event.target);
  return !(inside && rank < chain.local);
}

/** The candidates for the next keystroke, best first: most specific scope, then a complete binding
 *  before a longer one, then catalog order. */
function candidates(
  table: ActiveBinding[],
  typed: Chord[],
  chain: ScopeChain,
  typing: boolean,
): { binding: ActiveBinding; rank: number; complete: boolean }[] {
  const out: { binding: ActiveBinding; rank: number; complete: boolean; order: number }[] = [];
  table.forEach((binding, order) => {
    if (binding.chords.length < typed.length) return;
    for (let i = 0; i < typed.length; i++) if (binding.chords[i] !== typed[i]) return;
    const rank = chain.scopes.indexOf(binding.command.scope);
    if (rank < 0) return;
    // The typing guard applies to the first key only: once a sequence has started, the keys after
    // it are the sequence's, whatever has the focus.
    if (
      typed.length === 1 &&
      typing &&
      !binding.command.allowInText &&
      !ownsTyping(binding.command.scope) &&
      fightsText(typed[0])
    ) {
      return;
    }
    out.push({ binding, rank, complete: binding.chords.length === typed.length, order });
  });
  out.sort((a, b) => a.rank - b.rank || Number(b.complete) - Number(a.complete) || a.order - b.order);
  return out;
}

/** Whether the focus is on something Space or Enter presses: a button, a link, a menu item. */
function activatesControl(target: EventTarget | null): boolean {
  if (typeof Element === "undefined" || !(target instanceof Element)) return false;
  return !!target.closest(
    'button, a[href], summary, select, [role="button"], [role="link"], [role="menuitem"], [role="option"], [role="tab"], [role="checkbox"], [role="switch"], [role="radio"]',
  );
}

function swallow(event: KeyboardEvent): void {
  event.preventDefault();
  event.stopPropagation();
}

/**
 * Handles keystrokes against a binding table. One instance per window.
 *
 * # Two listeners, and why
 *
 * **Capture**, ahead of everything, for the keys that belong to what has the focus: commands whose
 * scope the focus is *in* (an explorer's F2, a grid's ⌘C, Monaco's ⌘L), and any sequence already in
 * progress. These have to win over Monaco's own keybinding table and over the webview's defaults.
 *
 * **Bubble**, after the page has had its say, for the screen's and the app's keys. A component that
 * still handles a key itself and calls `preventDefault` keeps it — the dispatcher only acts on what
 * nobody else wanted, which is what kept ⌘Z undoing text in an ordinary field.
 *
 * Inside Monaco the first key of a *sequence* is taken in capture as well: Monaco eats the keys it
 * knows, and ⌘K is one of them, so a bubble listener would never see ⌘K ⌘S. In xterm only the
 * terminal's own sequences are, so the shell keeps its control keys.
 *
 * # Sequences
 *
 * A key that starts a sequence (⌘K, ⌃⇧G) is swallowed and the overlay lists what can follow. A key
 * that is both complete and the start of something longer — ⌃⇧G opens Changes *and* starts the git
 * letters — runs at once and keeps the sequence open: going to Changes is harmless, and it is what
 * makes the letters discoverable. Escape, a key that continues nothing, a click or the window losing
 * focus all end it.
 */
export function createShortcutDispatcher(getTable: () => ActiveBinding[]) {
  const store = useShortcutSequenceStore;

  const start = (typed: Chord[], chain: ScopeChain, table: ActiveBinding[], typing: boolean) => {
    const options: SequenceOption[] = candidates(table, typed, chain, typing)
      .filter((c) => !c.complete)
      .map((c) => ({ id: c.binding.id, rest: c.binding.chords.slice(typed.length) }));
    store.getState().set(typed, options);
  };

  const continueSequence = (event: KeyboardEvent, chords: Chord[]) => {
    const pending = store.getState().pending ?? [];
    swallow(event);
    if (chords[0] === "Escape") {
      store.getState().set(null);
      return;
    }
    const table = getTable();
    const chain = scopeChain(event.target);
    for (const chord of chords) {
      const typed = [...pending, chord];
      const found = candidates(table, typed, chain, false);
      if (found.length === 0) continue;
      const best = found[0];
      if (best.complete) {
        store.getState().set(null);
        for (const candidate of found.filter((c) => c.complete)) {
          if (blockedByDialog(candidate.binding, chain, event, candidate.rank)) continue;
          if (runShortcut(candidate.binding.command, event)) {
            trackShortcut(candidate.binding.id);
            return;
          }
        }
        return;
      }
      start(typed, chain, table, false);
      return;
    }
    store.getState().set(null);
  };

  const handle = (event: KeyboardEvent, phase: "capture" | "bubble") => {
    if (store.getState().pending) {
      if (phase === "capture") {
        const chords = eventToChords(event);
        // A modifier pressed on its own is the first half of the next keystroke, not the next key.
        if (chords.length > 0) continueSequence(event, chords);
      }
      return;
    }
    if (event.repeat) return;
    if (phase === "bubble" && event.defaultPrevented) return;
    const chords = eventToChords(event);
    if (chords.length === 0) return;
    // A bare Space or Enter on a button, a link or a menu item is that control's own activation —
    // the most basic keyboard contract on the page — and no shortcut takes it.
    if ((chords[0] === "Space" || chords[0] === "Enter") && activatesControl(event.target)) return;
    const table = getTable();
    const chain = scopeChain(event.target);
    const typing = isTypingTarget(event.target);
    // Monaco eats ⌘K, so any sequence may start in capture there. In a terminal only the terminal's
    // own sequences do: the shell owns its control keys, and on Windows Ctrl+K is readline's "kill
    // to end of line", not the start of ⌘K ⌘S.
    const inCode = chain.scopes.includes("code");
    const inTerminal = chain.scopes.includes("terminal");
    const takesSequenceInCapture = (scope: string) =>
      inCode || (inTerminal && (scope === "terminal" || scope.startsWith("terminal.")));

    for (const chord of chords) {
      const found = candidates(table, [chord], chain, typing);
      if (found.length === 0) continue;
      const eligible = found.filter((c) =>
        phase === "capture"
          ? c.rank < chain.local || (!c.complete && takesSequenceInCapture(c.binding.command.scope))
          : c.rank >= chain.local,
      );
      for (const candidate of eligible) {
        if (blockedByDialog(candidate.binding, chain, event, candidate.rank)) continue;
        if (!candidate.complete) {
          swallow(event);
          start([chord], chain, table, typing);
          return;
        }
        if (runShortcut(candidate.binding.command, event)) {
          swallow(event);
          trackShortcut(candidate.binding.id);
          // Complete here *and* the start of something longer at the same scope: keep listening.
          if (found.some((c) => !c.complete && c.rank === candidate.rank)) start([chord], chain, table, typing);
          return;
        }
      }
      // This reading of the keystroke is bound to something, so it is *the* reading: a later one
      // (the character under ⌥ on a Latin Mac) is only for keystrokes the first one leaves unbound.
      // Whatever was not eligible in this phase gets its turn in the other.
      return;
    }
  };

  return {
    capture: (event: KeyboardEvent) => handle(event, "capture"),
    bubble: (event: KeyboardEvent) => handle(event, "bubble"),
  };
}

/**
 * Runs what a double tap of a lone modifier is bound to (`Shift Shift` — see `lib/modifierTap`),
 * answering whether something acted on it.
 *
 * The same rules as a keystroke, minus the typing guard: the most specific scope the focus is in
 * wins, and a dialog on top keeps it unless it names the command as an owner. No typing guard,
 * because a clean tap types nothing — a field, the code and a terminal all let it through.
 */
export function runModifierTap(table: ActiveBinding[], modifier: string, event: KeyboardEvent): boolean {
  const binding = `${modifier} ${modifier}`;
  const chain = scopeChain(event.target);
  const found = table
    .filter((candidate) => candidate.binding === binding)
    .map((candidate) => ({ candidate, rank: chain.scopes.indexOf(candidate.command.scope) }))
    .filter((c) => c.rank >= 0)
    .sort((a, b) => a.rank - b.rank);
  for (const { candidate, rank } of found) {
    if (blockedByDialog(candidate, chain, event, rank)) continue;
    if (runShortcut(candidate.command, event)) {
      trackShortcut(candidate.id);
      return true;
    }
  }
  return false;
}

/** Commands a satellite window binds — re-exported so the window hooks need one import. */
export { SHORTCUT_BY_ID };
