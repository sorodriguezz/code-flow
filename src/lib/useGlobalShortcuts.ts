import { useEffect } from "react";
import { useShortcutsStore } from "../state/shortcutsStore";
import { useTourStore } from "../state/tourStore";
import { useDataDirsStore } from "../state/dataDirsStore";
import type { ShortcutId } from "./shortcuts";
import { watchModifierKeys } from "./keys";
import { isMac } from "./platform";
import { createModifierTapDetector, isModifierTapBinding } from "./modifierTap";
import { watchPointer } from "./shortcutScopes";
import {
  buildBindingTable,
  cancelShortcutSequence,
  createShortcutDispatcher,
  runModifierTap,
  type ActiveBinding,
} from "./shortcutDispatcher";

/**
 * Binds every configured app shortcut to the window, once, from `App`.
 *
 * What a key does is decided by `createShortcutDispatcher`: the command bound to it in the most
 * specific scope the focus is in, with sequences (⌘K ⌘S) and per-platform keys. This hook only says
 * *when* the dispatcher listens.
 */
export function useGlobalShortcuts(): void {
  const overrides = useShortcutsStore((s) => s.overrides);
  const recording = useShortcutsStore((s) => s.recordingId !== null);
  const tourActive = useTourStore((s) => s.active);
  const dataDirsBlocked = useDataDirsStore((s) => s.status !== null && !s.status.ok);

  useEffect(() => {
    // While a row in settings is capturing keys, the app must not also *act* on them — otherwise
    // recording ⌘B would toggle the sidebar on the way in.
    if (recording) return;
    // Same reasoning during the guided tour, which drives these panels from its own steps: ⌘J in
    // the middle of it would open a terminal dock the current step doesn't mention and the next
    // step would silently close again. The tour's own keys are bound in the capture phase, ahead
    // of this handler, so Escape and the arrows keep working.
    if (tourActive) return;
    // And while the app is refusing to hold data. `DataDirsNotice` draws an unclosable screen for
    // that, but a `fixed inset-0` div only stops the mouse: every chord here still reached
    // `command.run()` behind it, and the command palette — which renders at `z-50`, *below* that
    // screen — would mount invisible under the scrim with its input autofocused, take typing, and
    // run whatever was selected on Enter. Each of those writes rows into a database that is not the
    // user's, which is the single thing the screen exists to prevent.
    if (dataDirsBlocked) return;
    return bindDispatcher(window, buildBindingTable(overrides));
  }, [overrides, recording, tourActive, dataDirsBlocked]);
}

/**
 * Puts a dispatcher on a window: the two keydown listeners (see `createShortcutDispatcher`), the
 * left/right Alt watch that tells Ctrl+Alt from AltGr on Windows, and the things that end a
 * sequence in progress — a click, or the window losing focus.
 */
function bindDispatcher(target: Window, table: ActiveBinding[]): () => void {
  const dispatcher = createShortcutDispatcher(() => table);
  const unwatch = watchModifierKeys(target);
  const unwatchPointer = watchPointer(target);
  target.addEventListener("keydown", dispatcher.capture, true);
  target.addEventListener("keydown", dispatcher.bubble);
  target.addEventListener("mousedown", cancelShortcutSequence, true);
  target.addEventListener("blur", cancelShortcutSequence);
  // Double taps of a lone modifier (⇧⇧): watched only when something is bound to one. Not part of
  // the keydown dispatcher — a tap is only a tap once the key comes back up. See `lib/modifierTap`.
  const unwatchTaps = table.some((binding) => isModifierTapBinding(binding.binding)) ? watchModifierTaps(target, table) : () => {};
  return () => {
    target.removeEventListener("keydown", dispatcher.capture, true);
    target.removeEventListener("keydown", dispatcher.bubble);
    target.removeEventListener("mousedown", cancelShortcutSequence, true);
    target.removeEventListener("blur", cancelShortcutSequence);
    unwatchTaps();
    unwatch();
    unwatchPointer();
    cancelShortcutSequence();
  };
}

/** The listeners behind `runModifierTap`: every key down and up, in capture so a component that
 *  stops a key's propagation cannot hide from the detector that another key was pressed. */
function watchModifierTaps(target: Window, table: ActiveBinding[]): () => void {
  const detector = createModifierTapDetector<KeyboardEvent>((modifier, event) => {
    runModifierTap(table, modifier, event);
  }, isMac());
  const reset = () => detector.reset();
  target.addEventListener("keydown", detector.keydown, true);
  target.addEventListener("keyup", detector.keyup, true);
  target.addEventListener("mousedown", reset, true);
  target.addEventListener("blur", reset);
  return () => {
    target.removeEventListener("keydown", detector.keydown, true);
    target.removeEventListener("keyup", detector.keyup, true);
    target.removeEventListener("mousedown", reset, true);
    target.removeEventListener("blur", reset);
  };
}

/**
 * A repository satellite's title-bar chords, and only those.
 *
 * Not `useGlobalShortcuts`: that binds *every* command, and most of them — switch view, open
 * settings, the palette, the workspace switcher — are ways to make a window show something else,
 * which is the one thing a satellite must not do. Binding the whole table there would give a
 * one-repository window a keystroke for the app rail it does not have.
 *
 * These are different in kind. Every one of them acts on the repository the window already holds,
 * through this window's own `repoStore`, and they are the exact chords the controls beside them
 * advertise in their tooltips — `useShortcutHint` reads the same bindings whichever window it
 * renders in, so without this the satellite's fetch button promised ⌘⇧R and nothing happened.
 *
 * **`branch.switcher` is on the list even though it opens a dialog**, which looks at first like the
 * navigation this hook exists to keep out. It is not: the list it opens is this repository's
 * branches, every action in it is a git command against this working copy, and it can no more make
 * the window show another repository than pull can. Its `run` toggles `uiStore`, and `uiStore` is
 * per webview — so the flag it sets is this window's own, and `SatelliteTitleBar` is what draws the
 * dialog from it. That is the test: does it act on the one thing this window holds?
 *
 * Rebinding still works: the chords are read from the same overrides the main window uses, so a
 * user who moves fetch to F5 moves it in both windows at once.
 */
export function useRemoteActionShortcuts(): void {
  useSatelliteShortcuts(REMOTE_ACTIONS);
}

const REMOTE_ACTIONS: readonly ShortcutId[] = ["git.fetch", "git.pull", "git.push", "git.refreshView", "branch.switcher"];

/**
 * A floating editor's chords — the editor's own, and only those.
 *
 * Save and word wrap need nothing from here with the caret in the code (Monaco's actions take them
 * through `installEditorShortcuts`); these are for the rest of the window — the tab strip, the
 * breadcrumb — and for the two that have no Monaco action at all: Save All, and ⌘W, which closes
 * the file and the window with it. Same test as the repository window's: every one of them acts on
 * the one thing this window holds.
 */
export function useFloatingEditorShortcuts(): void {
  useSatelliteShortcuts(FLOATING_EDITOR_ACTIONS);
}

const FLOATING_EDITOR_ACTIONS: readonly ShortcutId[] = [
  "editor.save",
  "editor.saveAll",
  "editor.closeTab",
  "editor.toggleWordWrap",
];

/** Binds a satellite's chosen commands to its window — see the two hooks above for which. Same
 *  dispatcher as the main window, over a table that holds only those commands. */
function useSatelliteShortcuts(ids: readonly ShortcutId[]): void {
  const overrides = useShortcutsStore((s) => s.overrides);

  useEffect(() => {
    const table = buildBindingTable(overrides, new Set<string>(ids));
    if (table.length === 0) return;
    return bindDispatcher(window, table);
  }, [overrides, ids]);
}
