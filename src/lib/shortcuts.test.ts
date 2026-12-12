import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));

const { SHORTCUT_BY_ID, SHORTCUT_COMMANDS } = await import("./shortcuts");
const { resolveDefault } = await import("../state/shortcutsStore");
const { bindingChords, splitChord } = await import("./keys");

/** The order `eventToChords` writes modifiers in — the only spelling a keypress can ever match. */
const MODIFIER_ORDER = ["Mod", "Ctrl", "Alt", "Shift"];

const PLATFORMS = [
  { name: "mac", mac: true },
  { name: "windows", mac: false },
] as const;

/** Every (command, binding) pair a platform ships. */
function shipped(mac: boolean) {
  return SHORTCUT_COMMANDS.flatMap((command) =>
    resolveDefault(command.defaultChord, mac).map((binding) => ({ command, binding })),
  );
}

/**
 * Pairs that share a key *on purpose*, in scopes that can be live at once. Every entry is a decision
 * with a reason; anything not on this list sharing a key in overlapping scopes is a collision.
 */
const ALLOWED_SHARED = new Set<string>([]);

describe("the shortcut registry's defaults", () => {
  for (const { name, mac } of PLATFORMS) {
    it(`spell every chord the way a keypress produces it (${name})`, () => {
      for (const { command, binding } of shipped(mac)) {
        for (const chord of bindingChords(binding)) {
          const { modifiers } = splitChord(chord);
          const ranks = modifiers.map((modifier) => MODIFIER_ORDER.indexOf(modifier));
          expect(ranks.every((rank) => rank >= 0), `${command.id}: ${binding}`).toBe(true);
          expect(
            ranks.every((rank, index) => index === 0 || ranks[index - 1] < rank),
            `${command.id}: "${binding}" is in an order eventToChords never writes`,
          ).toBe(true);
          if (!mac) expect(modifiers, `${command.id}: ⌃ is a Mac key — ${binding}`).not.toContain("Ctrl");
        }
      }
    });

    it(`never put Shift on a symbol key, which no keypress produces (${name})`, () => {
      // On a symbol, Shift is part of the character: ⇧` arrives as `~`, so `eventToChords` drops it.
      // Option is the exception on the Mac — ⌥⌘[ is read by position (`Mod+Alt+[`) because the glyph
      // it types (`“`) is not a key name.
      for (const { command, binding } of shipped(mac)) {
        for (const chord of bindingChords(binding)) {
          const { modifiers, base } = splitChord(chord);
          if (base.length !== 1 || /[A-Z0-9]/.test(base)) continue;
          if (mac && modifiers.includes("Alt")) continue;
          expect(modifiers, `${command.id}: ${binding}`).not.toContain("Shift");
          if (mac) expect(modifiers, `${command.id}: ${binding}`).not.toContain("Alt");
        }
      }
    });
  }

  it("leave alone the chords macOS keeps for itself", () => {
    // System-wide (the window never sees them) or the app menu's own key equivalents.
    const system = ["Mod+Alt+D", "Mod+Space", "Mod+Alt+Space", "Mod+Tab", "Mod+H", "Mod+Alt+H", "Mod+M", "Mod+Q", "Mod+`"];
    for (const { command, binding } of shipped(true)) {
      expect(system, `${command.id}: ${binding}`).not.toContain(bindingChords(binding)[0]);
    }
  });

  it("leave alone the chords Windows keeps for itself", () => {
    // `Mod` is Ctrl there. Task switching, the window menu, Start, Task Manager, the secure screen.
    const system = ["Alt+Tab", "Alt+F4", "Alt+Space", "Mod+Escape", "Mod+Shift+Escape", "Mod+Alt+Delete", "Mod+Alt+Space"];
    for (const { command, binding } of shipped(false)) {
      expect(system, `${command.id}: ${binding}`).not.toContain(bindingChords(binding)[0]);
    }
  });

  for (const { name, mac } of PLATFORMS) {
    it(`give a key to one command per scope (${name})`, () => {
      // Two commands may share a key only in scopes that are never in the same chain in the same
      // role — the most specific one wins, which is the point of scopes. In the *same* scope it is a
      // collision the dispatcher would settle by catalog order, silently.
      const seen = new Map<string, string>();
      const clashes: string[] = [];
      for (const { command, binding } of shipped(mac)) {
        const key = `${command.scope}|${binding}`;
        const other = seen.get(key);
        if (other && other !== command.id && !ALLOWED_SHARED.has(`${other}|${command.id}`)) {
          clashes.push(`${other} and ${command.id} on ${binding} in ${command.scope}`);
        }
        seen.set(key, command.id);
      }
      expect(clashes).toEqual([]);
    });

    it(`never make a key both a command and the start of a sequence in one scope, unless on purpose (${name})`, () => {
      // ⌃⇧G is both "open Changes" and the start of the git letters; the dispatcher runs the first
      // and keeps listening. Anything else like it would be ambiguous.
      const complete = new Map<string, string>();
      for (const { command, binding } of shipped(mac)) {
        if (bindingChords(binding).length === 1) complete.set(`${command.scope}|${binding}`, command.id);
      }
      const ambiguous: string[] = [];
      for (const { command, binding } of shipped(mac)) {
        const chords = bindingChords(binding);
        if (chords.length < 2) continue;
        const owner = complete.get(`${command.scope}|${chords[0]}`);
        if (owner && owner !== "git.openChanges") ambiguous.push(`${owner} vs ${command.id} (${binding})`);
      }
      expect(ambiguous).toEqual([]);
    });
  }

  it("give every command a name and a scope", () => {
    for (const command of SHORTCUT_COMMANDS) {
      expect(command.scope, command.id).toBeTruthy();
      expect(!!command.labelKey !== !!command.label, `${command.id} needs exactly one of labelKey / label`).toBe(true);
    }
  });

  it("keep ids unique across the catalog files", () => {
    const ids = SHORTCUT_COMMANDS.map((command) => command.id);
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
  });

  it("bind the editor's keys where VS Code does", () => {
    expect(resolveDefault(SHORTCUT_BY_ID.get("editor.saveAll")!.defaultChord, true)).toEqual(["Mod+Alt+S"]);
    expect(resolveDefault(SHORTCUT_BY_ID.get("editor.saveAll")!.defaultChord, false)).toEqual(["Mod+K S"]);
    expect(resolveDefault(SHORTCUT_BY_ID.get("editor.goToLine")!.defaultChord, true)).toEqual(["Ctrl+G"]);
    expect(resolveDefault(SHORTCUT_BY_ID.get("editor.goToLine")!.defaultChord, false)).toEqual(["Mod+G"]);
    expect(SHORTCUT_BY_ID.get("editor.findReferences")?.monacoCommand).toBe("cf-find-references");
    expect(SHORTCUT_BY_ID.get("editor.formatDocument")?.defaultChord).toBe("Alt+Shift+F");
  });

  it("reach the views by position", () => {
    for (let n = 1; n <= 9; n++) {
      expect(resolveDefault(SHORTCUT_BY_ID.get(`tab.${n}` as never)!.defaultChord, true)).toEqual([`Mod+${n}`]);
      expect(resolveDefault(SHORTCUT_BY_ID.get(`rail.${n}` as never)!.defaultChord, true)).toEqual([`Mod+Alt+${n}`]);
      expect(resolveDefault(SHORTCUT_BY_ID.get(`rail.${n}` as never)!.defaultChord, false)).toEqual([`Alt+${n}`]);
    }
  });

  it("open Codi's window from anywhere", () => {
    expect(SHORTCUT_BY_ID.get("codi.open")?.defaultChord).toBe("Mod+Alt+V");
    expect(SHORTCUT_BY_ID.get("codi.open")?.run).toBeTypeOf("function");
  });
});
