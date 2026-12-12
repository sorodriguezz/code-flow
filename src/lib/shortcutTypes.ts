import type { TranslationKey } from "./i18n/translations";

/**
 * One keystroke, as a canonical string: modifiers in a fixed order (`Mod`, `Ctrl`, `Alt`, `Shift`)
 * followed by one base key — `"Mod+Shift+P"`, `"Alt+ArrowLeft"`, `"F5"`.
 *
 * `Mod` is the platform's primary modifier: ⌘ on macOS, Ctrl on Windows/Linux. `Ctrl` is the
 * *literal* Control key and only ever appears on macOS, where ⌃ and ⌘ are different keys.
 */
export type Chord = string;

/**
 * What a command is bound to: one chord, or a **sequence** of them separated by a space —
 * `"Mod+K Mod+S"` is ⌘K followed by ⌘S, the way VS Code writes its two-step bindings. A space is a
 * safe separator because the space bar itself is spelled `Space`.
 */
export type Binding = string;

/**
 * A default that differs per platform. Either half may be left out (or `null`) to ship that
 * platform without a key — the command is still listed and assignable.
 *
 * Used where the two systems genuinely disagree: VS Code's ⌃G (go to line) on macOS is Ctrl+G on
 * Windows, which as `Mod+G` would be ⌘G — *find next* — on the Mac.
 */
export interface PlatformBinding {
  mac?: Binding | readonly Binding[] | null;
  win?: Binding | readonly Binding[] | null;
}

/** A command's shipped key: one binding, several alternatives, a per-platform pair, or none. */
export type DefaultBinding = Binding | readonly Binding[] | PlatformBinding | null;

/**
 * Where a command is live.
 *
 * Scopes are dotted paths, and a scope includes its parents: a command in `db` is live inside
 * `db.grid` too. A keystroke is matched against the chain of scopes the focus is in — the
 * `data-shortcut-scope` attributes around it (innermost first), then the scopes the runtime adds on
 * its own (`code` inside Monaco, `terminal` inside xterm), then the active view's scope, then
 * `global` — and **the most specific scope that has the chord wins**. That is what lets ⌘L select a
 * line in the code and focus the chat everywhere else, or ⌘N make a new note in Notes and a new file
 * in the explorer, without either one knowing about the other.
 */
export type ShortcutScope = string;

/** A label written next to its command, for the commands added after the translation files grew
 *  past the point where two people could safely edit them at once. */
export interface InlineLabel {
  es: string;
  en: string;
}

/**
 * A handler a component registers for a command (`useShortcutHandlers`). Returning `false` says
 * "not mine this time" — the dispatcher then tries the next handler, and then the next command
 * bound to the same keys — so a component can decline without stealing the key from someone else.
 */
export type ShortcutHandler = (event: KeyboardEvent) => boolean | void;

/** How a command is declared in a catalog file. */
export interface ShortcutDef {
  id: string;
  /** The Settings › Atajos panel and the cheat-sheet section it is listed under. */
  group: string;
  /** Where it is live — see `ShortcutScope`. */
  scope: ShortcutScope;
  /** Exactly one of `labelKey` or `label`. */
  labelKey?: TranslationKey;
  label?: InlineLabel;
  defaultChord: DefaultBinding;
  /**
   * A Monaco command id to trigger on the editor that holds the focus. Only meaningful in a scope
   * under `code`, which is the one place there is an editor to trigger it on.
   */
  monacoCommand?: string;
  /** What it does when no component registered a handler for it. May return `false` to decline. */
  run?: (event?: KeyboardEvent) => boolean | void;
  /**
   * Fires even with the caret in a text field, though the chord has no ⌘/Ctrl. For keys that type
   * nothing in the field they are meant for — Escape in a composer, Alt+digit on Windows.
   */
  allowInText?: boolean;
  /** Shown in the cheat sheet and in Settings, but not dispatched here — a key some other layer
   *  owns (the OS, xterm, a composer's own Enter) listed so it can be found. */
  informational?: boolean;
}

/**
 * Declares a catalog of commands with their ids kept as literals, so `ShortcutId` is the union of
 * every id in every catalog file and a typo in `useShortcutHandlers({ "nots.new": … })` is a type
 * error rather than a key that silently does nothing.
 */
export function defineShortcuts<const T extends readonly ShortcutDef[]>(defs: T): T {
  return defs;
}
