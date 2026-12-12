/**
 * Double taps of a modifier on its own — ⇧⇧, the way JetBrains opens «Search Everywhere».
 *
 * The keydown dispatcher can't see these: a modifier pressed alone is not a chord (`eventToChords`
 * answers nothing for it), and a press is only a *tap* once it has been let go without any other key
 * in between. So this watches keydown and keyup on its own and reports a double tap when:
 *
 * - the same modifier went down and up twice, each time on its own — any other key pressed while it
 *   was held (typing a capital letter, ⇧⌘P) or between the two taps cancels it;
 * - each press was short (`MAX_HOLD_MS`): Shift held while thinking, then released, is not a tap;
 * - the second tap ended within `WINDOW_MS` of the first;
 * - nothing was being composed by an input method.
 *
 * A clean tap types nothing, which is why the double tap is allowed everywhere — in a field, in the
 * code, in a terminal — the way JetBrains allows it in its editor. Typing never produces two clean
 * taps in a row: every capital letter has a key between the Shift going down and coming up.
 */

/** The modifiers a double tap can be made of, as `Binding` spells a lone modifier. */
export type TapModifier = "Shift" | "Alt" | "Ctrl" | "Mod";

/** The longest a press can be held and still count as a tap. */
export const MAX_HOLD_MS = 300;
/** How soon the second tap has to follow the first. */
export const WINDOW_MS = 350;

/** The binding a double tap is written as — two lone modifiers, a two-key sequence (`"Shift Shift"`). */
export function isModifierTapBinding(binding: string): binding is `${TapModifier} ${TapModifier}` {
  const parts = binding.split(" ");
  return parts.length === 2 && parts[0] === parts[1] && (TAP_MODIFIERS as readonly string[]).includes(parts[0]);
}

const TAP_MODIFIERS: readonly TapModifier[] = ["Shift", "Alt", "Ctrl", "Mod"];

/** The minimal slice of a `KeyboardEvent` the detector reads — so the tests can drive it by hand. */
export interface TapKeyEvent {
  key: string;
  repeat?: boolean;
  isComposing?: boolean;
  timeStamp: number;
}

/** Which lone modifier a key event is, on this platform, or `null` for any other key. */
function modifierOf(key: string, mac: boolean): TapModifier | null {
  if (key === "Shift") return "Shift";
  if (key === "Alt") return "Alt";
  if (key === "Meta") return mac ? "Mod" : null;
  if (key === "Control") return mac ? "Ctrl" : "Mod";
  return null;
}

export function createModifierTapDetector<E extends TapKeyEvent>(onDoubleTap: (modifier: TapModifier, event: E) => void, mac: boolean) {
  /** The modifier held right now, if it went down on its own and nothing has joined it. */
  let down: { modifier: TapModifier; at: number } | null = null;
  /** The last clean tap, waiting for its pair. */
  let last: { modifier: TapModifier; at: number } | null = null;

  const reset = () => {
    down = null;
    last = null;
  };

  const keydown = (event: E) => {
    if (event.isComposing) return reset();
    const modifier = modifierOf(event.key, mac);
    if (!modifier) return reset();
    if (event.repeat) {
      // Held long enough for the OS to repeat it: not a tap.
      down = null;
      return;
    }
    // A second modifier joining the first (⇧ then ⌘) spoils both.
    if (down && down.modifier !== modifier) return reset();
    down = { modifier, at: event.timeStamp };
  };

  const keyup = (event: E) => {
    const modifier = modifierOf(event.key, mac);
    if (!modifier) return;
    const press = down;
    down = null;
    if (!press || press.modifier !== modifier || event.timeStamp - press.at > MAX_HOLD_MS) {
      last = null;
      return;
    }
    if (last && last.modifier === modifier && event.timeStamp - last.at <= WINDOW_MS) {
      last = null;
      onDoubleTap(modifier, event);
      return;
    }
    last = { modifier, at: event.timeStamp };
  };

  return { keydown, keyup, reset };
}
