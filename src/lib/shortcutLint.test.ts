import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));

/**
 * The two habits that made the old keys break on one platform or one keyboard, kept out of `src`.
 *
 * 1. **`metaKey || ctrlKey` as "the modifier".** On a Mac ⌃ is a different key from ⌘ (⌃-click is
 *    the right click, ⌃Tab is not ⌘Tab), and on Windows ⊞ is nothing the app should claim. Use
 *    `isModClick` for a click, and the shortcut registry for a key. Checking that *no* modifier is
 *    held (`metaKey || ctrlKey || altKey`) is fine and is not flagged.
 * 2. **A letter read from `event.key` with ⌘/Ctrl held.** `key` is the character the layout types,
 *    which under ⌥ on a Mac or on another layout is not the letter on the keycap. Register the
 *    shortcut instead: the registry reads keys by position.
 *
 * A line that has a real reason (a trackpad pinch arrives as `ctrlKey` on every platform) carries
 * `shortcut-lint-ok: <reason>` on it or on the line above.
 */

const ROOT = join(__dirname, "..");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

const META_OR_CTRL = /(?<![!\w.])(\w+)\.(metaKey|ctrlKey)\s*\|\|\s*\1\.(metaKey|ctrlKey)/g;
const LETTER_FROM_KEY = /\.key(\.toLowerCase\(\))?\s*[!=]==\s*"[a-zA-Z]"/;
const MODIFIER = /\b(metaKey|ctrlKey)\b/;

function offences(): { meta: string[]; letters: string[] } {
  const meta: string[] = [];
  const letters: string[] = [];
  for (const file of sourceFiles(ROOT)) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      const trimmed = line.trim();
      if (trimmed.startsWith("*") || trimmed.startsWith("//") || trimmed.startsWith("/*")) return;
      if (line.includes("shortcut-lint-ok") || (i > 0 && lines[i - 1].includes("shortcut-lint-ok"))) return;
      const where = `${relative(ROOT, file)}:${i + 1}`;
      for (const match of line.matchAll(META_OR_CTRL)) {
        const before = line.slice(0, match.index);
        const after = line.slice(match.index + match[0].length);
        // "Any modifier held?" — a bail-out, not a reading of the modifier.
        const anyModifier = /\|\|\s*\w+\.(altKey|shiftKey)/.test(after) || /\w+\.(altKey|shiftKey)\s*\|\|\s*$/.test(before);
        if (match[2] !== match[3] && !anyModifier) meta.push(where);
      }
      if (LETTER_FROM_KEY.test(line) && MODIFIER.test(line)) letters.push(where);
    });
  }
  return { meta, letters };
}

describe("keyboard handling stays platform- and layout-safe", () => {
  const found = offences();

  it("never reads `metaKey || ctrlKey` as the primary modifier", () => {
    expect(found.meta).toEqual([]);
  });

  it("never reads a ⌘/Ctrl letter from `event.key`", () => {
    expect(found.letters).toEqual([]);
  });
});

describe("every shortcut does something", () => {
  it("has a `run`, a Monaco action, or a handler registered for it somewhere in `src`", async () => {
    const { SHORTCUT_COMMANDS } = await import("./shortcuts");
    // Handlers are registered by id (`useShortcutHandlers({ "db.run": … })`), so the id appears quoted
    // in the component that answers it — outside the catalog that declares it.
    const elsewhere = sourceFiles(ROOT)
      .filter((file) => !file.includes("shortcutCatalog") && !file.endsWith(join("lib", "shortcuts.ts")))
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");
    const idle = SHORTCUT_COMMANDS.filter(
      (c) => !c.run && !c.monacoCommand && !c.informational && !elsewhere.includes(`"${c.id}"`),
    ).map((c) => c.id);
    expect(SHORTCUT_COMMANDS.length).toBeGreaterThan(300);
    expect(idle).toEqual([]);
  });
});
