import { isMac } from "./platform";
import type { Binding, Chord } from "./shortcutTypes";
import { isModifierTapBinding } from "./modifierTap";

export type { Binding, Chord } from "./shortcutTypes";

/**
 * How the base key of a chord is decided, which is two rules and not one.
 *
 * **Keys that carry a character — punctuation — are read as the character the user's layout
 * produces** (`KeyboardEvent.key`), not as the position they occupy (`.code`). That is the whole
 * point: on a Spanish keyboard the key beside Enter types `ç`, and the key that types `\` is
 * somewhere else entirely, so "the key at the backslash position" and "the backslash key" are two
 * different keys. Monaco resolves its own keybindings by character, so reading position here meant
 * the app and the editor bound different keys on every non-US layout and the shortcut silently did
 * nothing — see `chordToMonaco`.
 *
 * **Keys that carry no character — letters, digits, arrows, F-keys, the numpad — are read by
 * position** (`.code`). Two reasons. Every layout that reshuffles punctuation (Spanish, Latin
 * American, Portuguese, Italian, UK, German) is still QWERTY, so for letters position and character
 * are the same key and there is nothing to gain; and on macOS `.key` under Option is the *alternate*
 * glyph — `⌥N` reports `˜` — which would record a chord nobody can read back.
 *
 * `CODE_SYMBOLS` survives as the fallback for the layouts and input methods that report no usable
 * character at all.
 */
const CODE_SYMBOLS: Record<string, string> = {
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  Comma: ",",
  Period: ".",
  Slash: "/",
};

const NAMED_CODES = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  "Insert",
  "Delete",
  "Backspace",
  "Enter",
  "Escape",
  "Tab",
  "Space",
]);

const MODIFIER_CODES = new Set([
  "ShiftLeft",
  "ShiftRight",
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "MetaLeft",
  "MetaRight",
  "CapsLock",
  "ContextMenu",
]);

/** The key a *position* names — letters, digits, the numpad, F-keys and the named keys — or null
 *  for a position that only means something through the character it types (punctuation). */
function positionKey(code: string): string | null {
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code.startsWith("Numpad")) return `Numpad${code.slice(6)}`;
  if (/^F\d{1,2}$/.test(code)) return code;
  if (NAMED_CODES.has(code)) return code;
  return null;
}

/** The base key read by the character it typed, or by position — the rules `CODE_SYMBOLS` documents. */
function baseKey(e: KeyboardEvent): string | null {
  const code = e.code;
  if (code && MODIFIER_CODES.has(code)) return null;

  const key = e.key;
  const printable = !!key && key.length === 1;

  // **By character, first**, for anything that types a symbol. This has to come before the position
  // rules below and not after: on a Spanish layout `/` is ⇧7 and on Latin American `\` is ⌥7, so a
  // `Digit7` test would claim the key before the character it produced was ever looked at — which
  // is how `⌘⇧7` on those keyboards and `⌘/` on a US one ended up as two chords for one keystroke.
  if (printable && !/[a-z0-9]/i.test(key) && key !== " ") return key;

  // **By position**, for letters, digits and the keys that carry no character for a layout to move.
  if (code) {
    const position = positionKey(code);
    if (position) return position;
  }

  // Nothing above matched — some IMEs, remote sessions and exotic keys report no usable `code`.
  // A dead key (`´`, `` ` ``, `¨` on the Latin layouts) is half of a character and says only
  // "Dead", so it is refused rather than guessed at.
  if (key && !["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "Dead"].includes(key)) {
    if (key === " ") return "Space";
    return key.length === 1 ? key.toUpperCase() : key;
  }
  return (code && CODE_SYMBOLS[code]) ?? null;
}

/** Whether the chord's base is a symbol rather than a letter, a digit or a named key. */
function isSymbolKey(base: string): boolean {
  return base.length === 1 && !/[A-Z0-9]/.test(base);
}

/** Whether a character is outside ASCII — on macOS under ⌥, the layout's *alternate* glyph. */
function isNonAscii(char: string): boolean {
  return char.length === 1 && char.charCodeAt(0) > 0x7e;
}

/**
 * Which Alt keys are physically down, by position, as far as this window has seen.
 *
 * `KeyboardEvent.altKey` does not say left or right, and on Windows the difference is everything:
 * the right one is AltGr (text: `€`, `@`, `\` on the Latin layouts) and the left one, with Ctrl, is
 * a shortcut. `getModifierState("AltGraph")` is the browser's own answer, but Windows reports
 * Ctrl+Alt *as* AltGr — so on a Spanish keyboard Ctrl+Alt+E typed `€` and every `Mod+Alt+E` binding
 * was dead. Watching the two keys by `code` is what tells them apart. `watchModifierKeys` installs it;
 * without it the browser's answer is all there is.
 */
const heldAlt = { left: false, right: false, watching: false };

/** Starts tracking left/right Alt in a window. Returns the disposer. */
export function watchModifierKeys(target: Window): () => void {
  const down = (e: KeyboardEvent) => {
    if (e.code === "AltLeft") heldAlt.left = true;
    else if (e.code === "AltRight") heldAlt.right = true;
  };
  const up = (e: KeyboardEvent) => {
    if (e.code === "AltLeft") heldAlt.left = false;
    else if (e.code === "AltRight") heldAlt.right = false;
  };
  // A key released while the window was in the background never reports its keyup.
  const reset = () => {
    heldAlt.left = false;
    heldAlt.right = false;
  };
  target.addEventListener("keydown", down, true);
  target.addEventListener("keyup", up, true);
  target.addEventListener("blur", reset);
  heldAlt.watching = true;
  return () => {
    target.removeEventListener("keydown", down, true);
    target.removeEventListener("keyup", up, true);
    target.removeEventListener("blur", reset);
    heldAlt.watching = false;
  };
}

/**
 * On Windows/Linux layouts that have an AltGr key (Spanish, Latin American, German, Portuguese…),
 * AltGr reports itself as Ctrl+Alt. Typing `€` (AltGr+E) would otherwise fire any `Mod+Alt+E`
 * binding. Events from the *right* Alt that produce a printable character are therefore text input,
 * not a shortcut.
 *
 * The left Alt with Ctrl is not AltGr, even when Windows reports it as such — see `heldAlt`. When the
 * keys are not being watched, the browser's `AltGraph` state is taken at its word, as it always was.
 */
function isAltGraphText(e: KeyboardEvent): boolean {
  if (!e.key || e.key.length !== 1) return false;
  if (heldAlt.watching && !isMac()) {
    if (heldAlt.right) return true;
    if (heldAlt.left) return false;
  }
  try {
    return e.getModifierState("AltGraph");
  } catch {
    return false;
  }
}

function compose(e: KeyboardEvent, base: string, mac: boolean, byCharacter: boolean): Chord {
  /**
   * On a symbol read by its character, the modifiers that *produced* the character are not
   * modifiers at all.
   *
   * On a Spanish layout `/` is literally ⇧7 and `}` is ⌥⇧ of another key; on Latin American, half
   * the punctuation a developer reaches for — `\ | { } [ ] @ #` — is behind Option. Recording those
   * as `Mod+Shift+/` or `Mod+Alt+}` would describe a keystroke that needs Shift (or Option) twice,
   * and would never match the `Mod+/` the same intent produces on a US keyboard. Dropping them is
   * what makes one stored chord mean one keystroke everywhere.
   *
   * Only on macOS for Option: on Windows and Linux, Alt does not change the character, so `Alt+/`
   * there is a real and different chord. (AltGr, which does, is refused outright.)
   */
  const symbol = byCharacter && isSymbolKey(base);
  const parts: string[] = [];
  if (mac ? e.metaKey : e.ctrlKey) parts.push("Mod");
  if (mac && e.ctrlKey) parts.push("Ctrl");
  if (e.altKey && !(symbol && mac)) parts.push("Alt");
  if (e.shiftKey && !symbol) parts.push("Shift");
  parts.push(base);
  return parts.join("+");
}

/**
 * Every chord a keystroke can stand for, most likely first.
 *
 * Usually one. Two when macOS's Option key makes the keystroke ambiguous: on a Spanish or Latin
 * American Mac, ⌥1 *types* `|`, so ⌘⌥1 is both "⌘⌥ and the 1 key" (the rail's first app) and "⌘|"
 * (what a US keyboard calls ⇧⌘\). The position reading comes first under Option — the glyphs Option
 * produces are a layout's alternates, and nobody thinks of ⌘⌥1 as "⌘|" — and the character reading
 * follows, so a binding recorded on a US keyboard is still reachable when nothing claims the first.
 *
 * And under Option a glyph outside ASCII is never a key name: ⌥⌘[ on a US Mac reports `“`, which
 * used to be recorded as the chord `⌘“`. Such a keystroke is read by its position instead (`⌘⌥[`).
 */
export function eventToChords(e: KeyboardEvent): Chord[] {
  if (isAltGraphText(e)) return [];
  const mac = isMac();
  if (!mac && e.metaKey) return [];
  const code = e.code;
  if (code && MODIFIER_CODES.has(code)) return [];
  const key = e.key;
  const printable = !!key && key.length === 1;
  const out: Chord[] = [];
  const add = (chord: Chord | null) => {
    if (chord && !out.includes(chord)) out.push(chord);
  };

  if (mac && e.altKey && code) {
    const position = positionKey(code);
    if (position) add(compose(e, position, mac, false));
    else if (printable && isNonAscii(key) && CODE_SYMBOLS[code]) add(compose(e, CODE_SYMBOLS[code], mac, false));
    if (printable && isNonAscii(key)) return out;
  }

  // Windows' left Ctrl+Alt on a letter or digit that the layout turns into a character (`€` on
  // Spanish E, `@` on Latin American Q). In a text field that is how the character is typed, so it
  // is text; anywhere else it is the shortcut the user pressed, by position.
  if (!mac && e.ctrlKey && e.altKey && printable && code && /^(Key|Digit)/.test(code) && !/[a-z0-9]/i.test(key)) {
    if (isTypingTarget(e.target)) return [];
    add(compose(e, positionKey(code) as string, mac, false));
    return out;
  }

  const base = baseKey(e);
  if (!base) return out;
  add(compose(e, base, mac, printable && base === key));
  return out;
}

/** The chord an event represents, or null if it isn't one (bare modifier, AltGr text input, or a
 * Windows-key combo, which the app deliberately leaves to the OS). The first of `eventToChords`. */
export function eventToChord(e: KeyboardEvent): Chord | null {
  return eventToChords(e)[0] ?? null;
}

/** The chords of a binding, in order — one for a plain binding, more for a sequence. */
export function bindingChords(binding: Binding): Chord[] {
  return binding.split(" ").filter(Boolean);
}

/**
 * A chord's modifiers and base key. Not a bare `split("+")`: the plus key itself is a base key
 * (`Mod++` is ⌘ and the + key), and splitting it naively loses it.
 */
export function splitChord(chord: Chord): { modifiers: string[]; base: string } {
  if (chord === "+") return { modifiers: [], base: "+" };
  if (chord.endsWith("++")) return { modifiers: chord.slice(0, -2).split("+").filter(Boolean), base: "+" };
  const parts = chord.split("+");
  return { modifiers: parts.slice(0, -1), base: parts[parts.length - 1] };
}

/** Whether a chord uses the platform's primary modifier. */
export function usesMod(chord: Chord): boolean {
  return splitChord(chord).modifiers.includes("Mod");
}

/** Whether the chord's base key is a function key — the one kind that produces no text, which is
 * what lets it be bound bare and fire even with the caret in a field. */
export function isFunctionKey(chord: Chord): boolean {
  return /^F\d{1,2}$/.test(splitChord(chord).base);
}

/** The ⌃ shortcuts every macOS text field already answers (Emacs-style: line start, line end, kill
 *  to end…). A ⌃ binding on one of these would take a text-editing key away from every field. */
const MAC_TEXT_CONTROL_KEYS = new Set(["A", "B", "D", "E", "F", "H", "K", "N", "O", "P", "T", "V", "Y"]);

/** Keys a text field uses for itself even with Alt or Shift held — moving and deleting by word. */
const TEXT_NAVIGATION_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Backspace",
  "Delete",
  "Enter",
  "Tab",
  "Space",
]);

/**
 * Whether a chord would fight a text field for the key: true for anything a field types or moves
 * the caret with. Those only fire away from a field (or when the command says `allowInText`).
 *
 * - ⌘/Ctrl chords never type, and fire everywhere — as in every editor.
 * - Function keys type nothing.
 * - On macOS, ⌥ chords type the layout's alternate glyphs (⌥2 is `€` or `@`), and ⌃ is the text
 *   fields' own Emacs keys for the letters listed above; any other ⌃ chord (⌃G, ⌃\`, ⌃Tab) is free.
 * - On Windows, Alt with a letter or digit types nothing (AltGr is refused before this), so Alt+1
 *   reaches the rail from inside a field. Alt with an arrow is still the field's.
 */
export function fightsText(chord: Chord): boolean {
  const { modifiers, base } = splitChord(chord);
  if (modifiers.includes("Mod")) return false;
  if (/^F\d{1,2}$/.test(base)) return false;
  if (base === "Escape") return false;
  const mac = isMac();
  if (mac && modifiers.includes("Ctrl")) {
    const textKey = modifiers.length === 1 && MAC_TEXT_CONTROL_KEYS.has(base);
    return textKey || TEXT_NAVIGATION_KEYS.has(base);
  }
  if (!mac && modifiers.includes("Alt")) return TEXT_NAVIGATION_KEYS.has(base);
  return true;
}

/**
 * A binding with no modifier at all would swallow ordinary typing, so the recorder rejects it as a
 * first key. Function keys and Escape are the exceptions: they produce no text. The *later* keys of
 * a sequence may be bare — ⌃⇧G then P — because by then the first key has already said "a command
 * is coming", which is the whole point of a sequence.
 */
export function isBindable(binding: Binding): boolean {
  // A double tap of a lone modifier (`Shift Shift`) types nothing either — see `lib/modifierTap`.
  if (isModifierTapBinding(binding)) return true;
  const first = bindingChords(binding)[0];
  if (!first) return false;
  const { modifiers, base } = splitChord(first);
  const hasModifier = modifiers.some((p) => p !== "Shift");
  return hasModifier || /^F\d{1,2}$/.test(base);
}

const MAC_MODIFIER_SYMBOLS: Record<string, string> = { Mod: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧" };
const PC_MODIFIER_LABELS: Record<string, string> = { Mod: "Ctrl", Ctrl: "Ctrl", Alt: "Alt", Shift: "Shift" };

const MAC_KEY_LABELS: Record<string, string> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  PageUp: "⇞",
  PageDown: "⇟",
  Home: "↖",
  End: "↘",
  Enter: "↩",
  Escape: "Esc",
  Backspace: "⌫",
  Delete: "⌦",
  Tab: "⇥",
  Space: "Space",
  // A lone modifier is a key of its own only in a double tap (`Shift Shift`, see `lib/modifierTap`).
  Shift: "⇧",
  Alt: "⌥",
  Mod: "⌘",
  Ctrl: "⌃",
};

const PC_KEY_LABELS: Record<string, string> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  PageUp: "PgUp",
  PageDown: "PgDn",
  Escape: "Esc",
  Backspace: "⌫",
  Delete: "Del",
  Tab: "Tab",
  Space: "Space",
};

/**
 * How a base key is *drawn*, when the user's keyboard draws it differently from its name — set from
 * the keyboard layout setting (`keyboardLayout`). Empty by default: a chord's base key is already
 * the character that layout types, see `eventToChords`.
 */
let keycapOverrides: Record<string, string> = {};

/** Replaces the base-key drawing table — see `keycapOverrides`. */
export function setKeycapOverrides(next: Record<string, string>): void {
  keycapOverrides = next;
}

/** One chord split into keycap labels for display, in the local platform's notation. */
function singleChordKeycaps(chord: Chord): string[] {
  const mac = isMac();
  const { modifiers, base } = splitChord(chord);
  const mods = modifiers.map((m) => (mac ? MAC_MODIFIER_SYMBOLS[m] : PC_MODIFIER_LABELS[m]) ?? m);
  const label = keycapOverrides[base] ?? (mac ? MAC_KEY_LABELS[base] : PC_KEY_LABELS[base]) ?? base;
  return [...mods, label];
}

/** A binding's keycaps, one group per keystroke — one group for a plain binding, more for a sequence. */
export function bindingKeycapGroups(binding: Binding): string[][] {
  return bindingChords(binding).map(singleChordKeycaps);
}

/** The separator drawn between the keystrokes of a sequence. */
export const SEQUENCE_SEPARATOR = "▸";

/**
 * The binding split into keycap labels for display. A sequence comes out flat with
 * `SEQUENCE_SEPARATOR` between its keystrokes; use `bindingKeycapGroups` to draw the groups apart.
 */
export function chordKeycaps(binding: Binding): string[] {
  const groups = bindingKeycapGroups(binding);
  return groups.flatMap((group, index) => (index === 0 ? group : [SEQUENCE_SEPARATOR, ...group]));
}

/** Single-string form of `chordKeycaps`, for tooltips and `title` attributes — `⌘K ⌘S`. */
export function chordLabel(binding: Binding): string {
  const joiner = isMac() ? "" : "+";
  return bindingKeycapGroups(binding)
    .map((group) => group.join(joiner))
    .join(" ");
}

/** Whether the event landed in something the user is typing into — a form field, a
 * contenteditable, or Monaco. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return !!target.closest(".monaco-editor");
}

/**
 * Whether a *click* carries the platform's primary modifier — ⌘ on macOS, Ctrl on Windows.
 *
 * Not `metaKey || ctrlKey`, which is what sixty handlers wrote: on a Mac ⌃-click is the right
 * click (it opens the context menu), and on Windows ⊞-click is nothing the app should claim.
 */
export function isModClick(event: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return isMac() ? event.metaKey : event.ctrlKey;
}
