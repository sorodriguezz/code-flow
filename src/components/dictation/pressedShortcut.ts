import { bindingChords, eventToChords } from "../../lib/keys";
import type { ShortcutId } from "../../lib/shortcuts";
import { bindingsFor, useShortcutsStore } from "../../state/shortcutsStore";

/**
 * Whether a keydown is one of a command's keys — every binding it has, as the user set them, and
 * every reading of the keystroke (`eventToChords`: the position, then the character on a Latin
 * layout).
 *
 * For the windows that bind a key by hand because they mount no dispatcher for it — dictation in a
 * detached window, Codi's own. Single-chord bindings only: a sequence needs the dispatcher's state.
 */
export function pressedShortcut(event: KeyboardEvent, id: ShortcutId): boolean {
  const chords = eventToChords(event);
  if (chords.length === 0) return false;
  return bindingsFor(id, useShortcutsStore.getState().overrides).some((binding) => {
    const keys = bindingChords(binding);
    return keys.length === 1 && chords.includes(keys[0]);
  });
}
