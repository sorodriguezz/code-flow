import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("./platform", () => ({ isMac: () => true, currentPlatform: () => "macos" }));
vi.mock("./usageTracker", () => ({ trackShortcut: () => {} }));

/** The chain the next keystroke is in — set per test, instead of a DOM. */
let chain = { scopes: ["global"], local: 0 };
let typing = false;
vi.mock("./shortcutScopes", () => ({ scopeChain: () => chain, shortcutAnchor: (target: unknown) => target }));
vi.mock("./keys", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./keys")>();
  return { ...actual, isTypingTarget: () => typing };
});

const { createShortcutDispatcher, useShortcutSequenceStore } = await import("./shortcutDispatcher");
const { registerShortcutHandler } = await import("./shortcutHandlers");
const { bindingChords } = await import("./keys");
type Table = Parameters<typeof createShortcutDispatcher>[0] extends () => infer T ? T : never;

const ran: string[] = [];

function command(id: string, scope: string, binding: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    binding,
    chords: bindingChords(binding),
    command: { id, scope, group: "general", label: { es: id, en: id }, defaultChord: binding, run: () => void ran.push(id), ...extra },
  };
}

function press(key: string, code: string, mods: { meta?: boolean; ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) {
  let prevented = false;
  const event = {
    key,
    code,
    metaKey: !!mods.meta,
    ctrlKey: !!mods.ctrl,
    shiftKey: !!mods.shift,
    altKey: !!mods.alt,
    repeat: false,
    target: null,
    getModifierState: () => false,
    preventDefault: () => (prevented = true),
    stopPropagation: () => {},
    get defaultPrevented() {
      return prevented;
    },
  } as unknown as KeyboardEvent;
  return event;
}

function dispatch(table: Table, event: KeyboardEvent) {
  const dispatcher = createShortcutDispatcher(() => table);
  dispatcher.capture(event);
  dispatcher.bubble(event);
  return event;
}

beforeEach(() => {
  ran.length = 0;
  chain = { scopes: ["global"], local: 0 };
  typing = false;
  useShortcutSequenceStore.getState().set(null);
});

describe("which command a key runs", () => {
  it("runs the command in the most specific scope the focus is in", () => {
    const table = [command("chat.focus", "global", "Mod+L"), command("code.selectLine", "code", "Mod+L")] as Table;
    chain = { scopes: ["code", "editor", "repo", "global"], local: 1 };
    dispatch(table, press("l", "KeyL", { meta: true }));
    expect(ran).toEqual(["code.selectLine"]);
    ran.length = 0;
    chain = { scopes: ["git.graph", "git", "repo", "global"], local: 0 };
    dispatch(table, press("l", "KeyL", { meta: true }));
    expect(ran).toEqual(["chat.focus"]);
  });

  it("asks the next command when a handler declines", () => {
    const table = [command("grid.copy", "db.grid", "Mod+C", { run: undefined }), command("app.copy", "global", "Mod+C")] as Table;
    chain = { scopes: ["db.grid", "db", "global"], local: 2 };
    const off = registerShortcutHandler("grid.copy" as never, { current: () => false });
    try {
      dispatch(table, press("c", "KeyC", { meta: true }));
      expect(ran).toEqual(["app.copy"]);
    } finally {
      off();
    }
  });

  it("leaves a key alone when nothing is bound to it", () => {
    const event = dispatch([command("a", "global", "Mod+B")] as Table, press("j", "KeyJ", { meta: true }));
    expect(event.defaultPrevented).toBe(false);
  });

  it("keeps keys that type text away from a field, unless the command allows it", () => {
    typing = true;
    const table = [command("graph.head", "global", "H"), command("rail.1", "global", "Ctrl+1", { allowInText: true })] as Table;
    dispatch(table, press("h", "KeyH"));
    expect(ran).toEqual([]);
    dispatch(table, press("1", "Digit1", { ctrl: true }));
    expect(ran).toEqual(["rail.1"]);
  });

  it("lets Monaco's own scope take ⌥ chords with the caret in the code", () => {
    typing = true;
    chain = { scopes: ["code", "global"], local: 1 };
    dispatch([command("code.wrap", "code", "Alt+Z")] as Table, press("Ω", "KeyZ", { alt: true }));
    expect(ran).toEqual(["code.wrap"]);
  });
});

describe("sequences", () => {
  it("waits for the second key and lists what can follow", () => {
    const table = [command("app.keybindings", "global", "Mod+K Mod+S"), command("code.foldAll", "global", "Mod+K Mod+0")] as Table;
    dispatch(table, press("k", "KeyK", { meta: true }));
    expect(useShortcutSequenceStore.getState().pending).toEqual(["Mod+K"]);
    expect(useShortcutSequenceStore.getState().options.map((o) => o.id).sort()).toEqual(["app.keybindings", "code.foldAll"]);
    dispatch(table, press("s", "KeyS", { meta: true }));
    expect(ran).toEqual(["app.keybindings"]);
    expect(useShortcutSequenceStore.getState().pending).toBeNull();
  });

  it("ends on Escape or on a key that continues nothing, and swallows it", () => {
    const table = [command("app.keybindings", "global", "Mod+K Mod+S")] as Table;
    dispatch(table, press("k", "KeyK", { meta: true }));
    const stray = dispatch(table, press("x", "KeyX"));
    expect(stray.defaultPrevented).toBe(true);
    expect(useShortcutSequenceStore.getState().pending).toBeNull();
    dispatch(table, press("k", "KeyK", { meta: true }));
    dispatch(table, press("Escape", "Escape"));
    expect(useShortcutSequenceStore.getState().pending).toBeNull();
    expect(ran).toEqual([]);
  });

  it("runs a key that is also the start of a sequence, and keeps listening", () => {
    const table = [command("git.openChanges", "global", "Ctrl+Shift+G"), command("git.pull", "global", "Ctrl+Shift+G P")] as Table;
    dispatch(table, press("g", "KeyG", { ctrl: true, shift: true }));
    expect(ran).toEqual(["git.openChanges"]);
    expect(useShortcutSequenceStore.getState().pending).toEqual(["Ctrl+Shift+G"]);
    dispatch(table, press("p", "KeyP"));
    expect(ran).toEqual(["git.openChanges", "git.pull"]);
  });

  it("in a terminal, starts only the terminal's own sequences before the shell sees the key", () => {
    // Ctrl+K is readline's "kill to end of line" on Windows: the app's ⌘K sequences must not take
    // it in capture, ahead of xterm. They still get the bubble, if the shell leaves the key alone.
    chain = { scopes: ["terminal", "global"], local: 1 };
    typing = true;
    const global = [command("app.keybindings", "global", "Mod+K Mod+S")] as Table;
    createShortcutDispatcher(() => global).capture(press("k", "KeyK", { meta: true }));
    expect(useShortcutSequenceStore.getState().pending).toBeNull();
    const own = [command("terminal.kill", "terminal", "Mod+K Mod+X")] as Table;
    createShortcutDispatcher(() => own).capture(press("k", "KeyK", { meta: true }));
    expect(useShortcutSequenceStore.getState().pending).toEqual(["Mod+K"]);
  });

  it("accepts the later keys of a sequence even in a text field", () => {
    const table = [command("git.openChanges", "global", "Ctrl+Shift+G"), command("git.pull", "global", "Ctrl+Shift+G P")] as Table;
    typing = true;
    dispatch(table, press("g", "KeyG", { ctrl: true, shift: true }));
    dispatch(table, press("p", "KeyP"));
    expect(ran).toEqual(["git.openChanges", "git.pull"]);
  });
});
