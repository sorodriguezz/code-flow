import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));

const { applyChange, convertKey, parseJsonc, planImport, readKeybindingsFile } = await import("./vscodeKeybindings");
const { SHORTCUT_COMMANDS } = await import("./shortcuts");
const { scopeName, scopesLiveTogether } = await import("./shortcutScopeLabels");

describe("reading VS Code's keybindings.json", () => {
  it("takes comments and trailing commas, and leaves // inside strings", () => {
    const text = `// Place your key bindings in this file
[
  /* a block */
  { "key": "cmd+k cmd+s", "command": "workbench.action.openGlobalKeybindings", "when": "resourceScheme == 'http://x'" },
  { "key": "ctrl+shift+p", "command": "workbench.action.showCommands", },
]`;
    expect(parseJsonc(text)).toHaveLength(2);
    const entries = readKeybindingsFile(text);
    expect(entries[0].when).toBe("resourceScheme == 'http://x'");
    expect(entries[1].command).toBe("workbench.action.showCommands");
  });

  it("converts keys for each platform", () => {
    expect(convertKey("cmd+k cmd+s", true)).toBe("Mod+K Mod+S");
    expect(convertKey("ctrl+shift+p", false)).toBe("Mod+Shift+P");
    expect(convertKey("ctrl+shift+p", true)).toBe("Ctrl+Shift+P");
    expect(convertKey("cmd+shift+/", true)).toBe("Mod+?");
    expect(convertKey("cmd+alt+[", true)).toBe("Mod+Alt+[");
    expect(convertKey("shift+alt+f", false)).toBe("Alt+Shift+F");
    expect(convertKey("f8", false)).toBe("F8");
    expect(convertKey("ctrl+up", false)).toBe("Mod+ArrowUp");
    expect(convertKey("cmd+p", false)).toBeNull();
    expect(convertKey("win+e", false)).toBeNull();
  });

  it("maps workbench ids and Monaco actions, and reads removals", () => {
    const plan = planImport(
      [
        { key: "cmd+e", command: "workbench.action.quickOpen" },
        { key: "cmd+p", command: "-workbench.action.quickOpen" },
        { key: "cmd+shift+7", command: "editor.action.commentLine" },
        { key: "cmd+j", command: "some.extension.command" },
      ],
      SHORTCUT_COMMANDS,
      true,
    );
    const goTo = plan.changes.find((c) => c.id === "editor.goToFile");
    expect(goTo).toEqual({ id: "editor.goToFile", add: ["Mod+E"], remove: ["Mod+P"] });
    expect(plan.changes.some((c) => c.id === "editor.toggleComment")).toBe(true);
    expect(plan.unmapped).toEqual(["some.extension.command"]);
    expect(applyChange(["Mod+P"], goTo!)).toEqual(["Mod+E"]);
  });
});

describe("where a command works, in words", () => {
  it("names scopes and their parts", () => {
    expect(scopeName("global", "es")).toBe("En toda la app");
    expect(scopeName("db.grid", "es")).toBe("En Bases de datos · tabla de resultados");
    expect(scopeName("git.changes.list", "en")).toBe("In Changes · list");
  });

  it("asks only about scopes that can be live together", () => {
    expect(scopesLiveTogether("notes", "editor")).toBe(false);
    expect(scopesLiveTogether("notes", "global")).toBe(true);
    expect(scopesLiveTogether("db", "db.grid")).toBe(true);
    expect(scopesLiveTogether("db.grid", "db.console")).toBe(false);
    expect(scopesLiveTogether("repo", "git.graph")).toBe(true);
  });
});
