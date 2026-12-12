import type { Monaco } from "@monaco-editor/react";
import type { IDisposable } from "monaco-editor";
import { SHORTCUT_COMMANDS } from "./shortcuts";
import { chordToMonaco } from "./monacoKeys";
import { bindingChords, eventToChords, fightsText, isTypingTarget } from "./keys";
import { scopeChain } from "./shortcutScopes";
import type { Binding } from "./shortcutTypes";
import { bindingsFor, defaultBindings, useShortcutsStore, type BindingOverrides } from "../state/shortcutsStore";

/**
 * Makes the editor's own keys whatever the user set. The keys themselves are dispatched by the app's
 * dispatcher (`shortcutDispatcher`, the `code` scope); what is left here is taking a *moved* key off
 * Monaco's own table.
 *
 * # Why not Monaco's keybinding table
 *
 * That was the first design, and it cannot be made right. Monaco takes a `KeyCode`, which names a
 * key on a *US* keyboard, and resolves it against the live layout — `KeyCode.Slash` means "whatever
 * types `/` here", which on a Spanish keyboard is ⇧7. This app records chords from
 * `KeyboardEvent.key`, the character the keystroke actually produced. The two agree on a US layout
 * and diverge everywhere else, in ways that are not a fixed offset you can correct for: `}` is ⇧]
 * on US and ⌥⇧ of another key on Latin American, and handing Monaco `Shift|BracketRight` for it got
 * resolved back to plain `⌘]` — which is Monaco's own *indent* command. The shortcut did not fail
 * silently; it did something else.
 *
 * So the translation layer is gone. The chord the user recorded is compared against the chord the
 * keystroke produces, both computed by `eventToChord`, and the matching command is triggered on the
 * editor by id. There is no second notion of what a key is, so there is nothing left to disagree.
 *
 * # Where the keys are taken
 *
 * By the dispatcher, on the window in capture phase, ahead of Monaco's own handler: the `code`
 * scope is live inside an editor minus the widgets that host a text field of their own (the find,
 * replace and rename boxes, all inside `.monaco-inputbox`), where ⌘Z has to undo *typing in the
 * box*. See `scopeChain`.
 *
 * Global rather than per-instance, deliberately. "How do I comment a line" should not have a
 * different answer depending on whether the caret is in a file, a SQL console or a request body.
 * The exceptions are our own `cf-…` actions, which only the Editor's panes register — a host with a
 * meaning of its own for ⌘Enter keeps it (see `runShortcut`).
 *
 * # What is still removed from Monaco's table
 *
 * Only the shipped chord of a command the user has actually *moved*. Left in place it would keep
 * firing from its old key, so a rebinding would appear not to have taken. A command still on its
 * default needs no removal: the dispatcher swallows the key before Monaco's table is consulted, and
 * leaving Monaco's entry alone means the action still works in any context it stays out of.
 *
 * One key comes off for good, in `lib/monacoSetup` rather than here because every Monaco host loads
 * that one and not this: ⌘⇧Space (parameter hints), which is dictation's.
 */
export function installEditorShortcuts(monaco: Monaco, overrides: BindingOverrides): IDisposable {
  const removals: { keybinding: number; command: string | null }[] = [];

  for (const command of SHORTCUT_COMMANDS) {
    if (!command.monacoCommand) continue;
    const current = bindingsFor(command.id, overrides);
    const shipped = defaultBindings(command);
    if (current.length === shipped.length && current.every((b, i) => b === shipped[i])) continue;
    // Moved or cleared: the shipped keys come off Monaco's table, so they cannot stand in for the
    // ones the user chose (or removed).
    const target = monacoRuleFor(command.monacoCommand);
    if (target === undefined) continue;
    for (const binding of shipped) {
      const keybinding = bindingToMonaco(binding, monaco);
      if (keybinding !== null) removals.push({ keybinding, command: target });
    }
  }

  return monaco.editor.addKeybindingRules(removals);
}

/**
 * Which of Monaco's rules a moved command takes off its table, as an `addKeybindingRules` command:
 * `-id` removes that command's *default* on the key and nothing else, so a SQL console's or a
 * request body's own ⌘Enter (an `addCommand`, registered on the same key) survives someone moving
 * "insert line below". `null` blanks the key for every command, which is only right for one of
 * our actions that put a Monaco keybinding of its own on it (`cf-toggle-word-wrap`'s ⌥Z, there for
 * the macOS `Ω`). `undefined`: nothing of Monaco's sits on the shipped key.
 */
function monacoRuleFor(monacoCommand: string): string | null | undefined {
  if (!monacoCommand.startsWith("cf-")) return `-${monacoCommand}`;
  if (monacoCommand in WRAPPED_BUILTINS) return `-${WRAPPED_BUILTINS[monacoCommand]}`;
  return OWN_KEYBINDINGS.has(monacoCommand) ? null : undefined;
}

/** Our actions that stand in for one of Monaco's on the same key — moving ours has to take Monaco's
 *  off too, or the key goes on doing the built-in. */
const WRAPPED_BUILTINS: Record<string, string> = {
  "cf-insert-line-after": "editor.action.insertLineAfter",
  "cf-insert-line-before": "editor.action.insertLineBefore",
  "cf-format": "editor.action.formatDocument",
};

/** Our actions registered with a Monaco keybinding of their own (`addAction({ keybindings })`). */
const OWN_KEYBINDINGS = new Set(["cf-toggle-word-wrap"]);

/**
 * Whether a keystroke is one the app answers where it landed — bound, in the scopes around the
 * focus, to some command the dispatcher would run.
 *
 * For the components that swallow every key so it cannot reach something behind them (a search box
 * over a terminal, a notebook's `input()` prompt, xterm on Windows): they let *these* through, so
 * ⌘P, ⌘J or ⌃` still work with the caret in them, and keep everything else. Read the same way the
 * dispatcher reads it — the typing guard included, so a bare letter bound in a canvas never counts
 * in a text field.
 */
export function isAppChord(event: KeyboardEvent, opts: { skipScopes?: readonly string[] } = {}): boolean {
  const chords = eventToChords(event);
  if (chords.length === 0) return false;
  const chain = scopeChain(event.target);
  const typing = isTypingTarget(event.target);
  const overrides = useShortcutsStore.getState().overrides;
  for (const command of SHORTCUT_COMMANDS) {
    if (command.informational) continue;
    if (!chain.scopes.includes(command.scope)) continue;
    if (opts.skipScopes?.some((scope) => command.scope === scope || command.scope.startsWith(`${scope}.`))) continue;
    for (const binding of bindingsFor(command.id, overrides)) {
      const first = bindingChords(binding)[0];
      if (!first || !chords.includes(first)) continue;
      if (typing && !command.allowInText && !ownsTyping(command.scope) && fightsText(first)) continue;
      return true;
    }
  }
  return false;
}

function ownsTyping(scope: string): boolean {
  return scope === "code" || scope.startsWith("code.") || scope === "terminal" || scope.startsWith("terminal.");
}

/** A binding as Monaco's keybinding number — a two-key sequence through `KeyMod.chord`. */
export function bindingToMonaco(binding: Binding, monaco: Monaco): number | null {
  const chords = bindingChords(binding);
  if (chords.length === 1) return chordToMonaco(chords[0], monaco);
  if (chords.length !== 2) return null;
  const first = chordToMonaco(chords[0], monaco);
  const second = chordToMonaco(chords[1], monaco);
  return first === null || second === null ? null : monaco.KeyMod.chord(first, second);
}
