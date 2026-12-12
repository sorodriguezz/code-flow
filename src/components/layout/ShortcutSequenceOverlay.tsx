import { Kbd } from "../common/Button";
import { useShortcutSequenceStore } from "../../lib/shortcutDispatcher";
import { SHORTCUT_BY_ID, shortcutName } from "../../lib/shortcuts";
import { bindingKeycapGroups } from "../../lib/keys";
import { useLanguageStore } from "../../state/languageStore";

/**
 * What a sequence can do next, while it waits for its next key.
 *
 * ⌘K, ⌃⇧G and the rest are a first key with a list behind it, and a list nobody can see is a list
 * nobody learns: VS Code only says "waiting for the second key", which is why few people use its
 * chords. This draws the list — each next key and what it does — at the bottom of the window,
 * without taking the focus (it is not a dialog: the next key goes to the dispatcher, which is what
 * ends the sequence and this with it). Escape, a click, or any key that continues nothing closes it.
 */
export function ShortcutSequenceOverlay() {
  const pending = useShortcutSequenceStore((s) => s.pending);
  const options = useShortcutSequenceStore((s) => s.options);
  // Re-render when the language changes, so the names follow it.
  useLanguageStore((s) => s.language);
  if (!pending || options.length === 0) return null;

  const pressed = bindingKeycapGroups(pending.join(" "));
  const rows = options
    .map((option) => {
      const command = SHORTCUT_BY_ID.get(option.id);
      return command ? { id: option.id, keys: bindingKeycapGroups(option.rest.join(" ")), name: shortcutName(command) } : null;
    })
    .filter((row): row is NonNullable<typeof row> => row !== null)
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-10 z-[90] flex justify-center px-4"
    >
      <div className="max-h-[50vh] w-[min(560px,100%)] overflow-auto rounded-xl border border-[var(--cf-border)] bg-[var(--cf-elevated,var(--cf-surface))] p-3 shadow-[0_12px_40px_rgba(0,0,0,0.35)]">
        <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">
          {pressed.map((group, index) => (
            <span key={index} className="flex items-center gap-0.5">
              {group.map((cap, capIndex) => (
                <Kbd key={capIndex}>{cap}</Kbd>
              ))}
            </span>
          ))}
          <span className="ml-1">…</span>
        </div>
        <ul className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
          {rows.map((row) => (
            <li key={row.id} className="flex min-w-0 items-center gap-2 text-[12.5px] text-[var(--cf-text)]">
              <span className="flex shrink-0 items-center gap-1">
                {row.keys.map((group, index) => (
                  <span key={index} className="flex items-center gap-0.5">
                    {group.map((cap, capIndex) => (
                      <Kbd key={capIndex}>{cap}</Kbd>
                    ))}
                  </span>
                ))}
              </span>
              <span className="truncate">{row.name}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
