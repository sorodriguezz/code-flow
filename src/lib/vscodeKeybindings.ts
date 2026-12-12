import type { Binding } from "./shortcutTypes";
import type { ShortcutCommand, ShortcutId } from "./shortcuts";

/**
 * VS Code's `keybindings.json`, read into this app's bindings — Settings › Atajos › «Importar de
 * VS Code». The editor already behaves like VS Code (3.0.13), so the keys someone moved there are
 * keys they will reach for here.
 *
 * Pure: it parses, converts and maps, and the screen shows the result before anything is applied.
 */

/** One entry of the file as written. */
export interface VsCodeEntry {
  key: string;
  command: string;
  when?: string;
}

/** What the file asks of one of this app's commands. */
export interface ImportChange {
  id: ShortcutId;
  /** Keys to give it (the file's bindings for the command, in the file's order). */
  add: Binding[];
  /** Keys to take off it — the file's `-command` entries. */
  remove: Binding[];
}

export interface ImportPlan {
  changes: ImportChange[];
  /** Commands of the file this app has no counterpart for. */
  unmapped: string[];
  /** Keys that could not be written in this app's notation (a Windows key, an unknown key name). */
  unreadable: string[];
}

/**
 * JSON with comments and trailing commas, as VS Code writes and reads it. Comments are removed
 * outside strings only — a `//` inside `"when": "resourceScheme == 'http://'"` stays.
 */
export function parseJsonc(text: string): unknown {
  let out = "";
  let i = 0;
  let inString = false;
  while (i < text.length) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") {
        out += text[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (c === '"') inString = false;
      i++;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
      i++;
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  // Trailing commas before `]` or `}`.
  out = out.replace(/,(\s*[\]}])/g, "$1");
  return JSON.parse(out);
}

/** The entries of a `keybindings.json`, skipping anything that is not `{ key, command }`. */
export function readKeybindingsFile(text: string): VsCodeEntry[] {
  const parsed = parseJsonc(text);
  if (!Array.isArray(parsed)) throw new Error("keybindings.json is a list of { key, command } entries");
  const out: VsCodeEntry[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const { key, command, when } = item as Record<string, unknown>;
    if (typeof key !== "string" || typeof command !== "string" || !key.trim() || !command.trim()) continue;
    out.push({ key: key.trim(), command: command.trim(), when: typeof when === "string" ? when : undefined });
  }
  return out;
}

const NAMED: Record<string, string> = {
  enter: "Enter",
  escape: "Escape",
  esc: "Escape",
  backspace: "Backspace",
  delete: "Delete",
  tab: "Tab",
  space: "Space",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  pageup: "PageUp",
  pagedown: "PageDown",
  home: "Home",
  end: "End",
  insert: "Insert",
};

/** US positions: Shift on a symbol key types this — and this app writes the character, not Shift. */
const SHIFTED: Record<string, string> = {
  "`": "~",
  "-": "_",
  "=": "+",
  "[": "{",
  "]": "}",
  "\\": "|",
  ";": ":",
  "'": '"',
  ",": "<",
  ".": ">",
  "/": "?",
};

/**
 * One VS Code chord (`cmd+shift+p`, `ctrl+alt+[`) in this app's notation for one platform, or `null`
 * when it cannot be written here: the Windows key, a key name this app has no word for.
 */
export function convertChord(chord: string, mac: boolean): string | null {
  const parts = chord.toLowerCase().split("+");
  // `ctrl++` — the plus key itself.
  let base = parts.pop() ?? "";
  if (base === "" && parts[parts.length - 1] === "") {
    parts.pop();
    base = "+";
  }
  let mod = false;
  let ctrl = false;
  let alt = false;
  let shift = false;
  for (const part of parts) {
    if (part === "cmd" || part === "meta") {
      if (!mac) return null;
      mod = true;
    } else if (part === "win") return null;
    else if (part === "ctrl") {
      if (mac) ctrl = true;
      else mod = true;
    } else if (part === "alt" || part === "option") alt = true;
    else if (part === "shift") shift = true;
    else return null;
  }

  let key: string;
  if (/^[a-z]$/.test(base)) key = base.toUpperCase();
  else if (/^[0-9]$/.test(base)) key = base;
  else if (/^f([1-9]|1[0-9]|2[0-4])$/.test(base)) key = base.toUpperCase();
  else if (NAMED[base]) key = NAMED[base];
  else if (/^numpad[0-9]$/.test(base)) key = `Numpad${base.slice(6)}`;
  else if (base in SHIFTED || base === "+") {
    key = base;
    // A symbol is written as the character it types: ⇧/ is `?`. Except with ⌥ on the Mac, where the
    // key is read by position (`Mod+Alt+[`), as `eventToChords` reads it.
    if (shift && SHIFTED[base] && !(mac && alt)) {
      key = SHIFTED[base];
      shift = false;
    }
  } else return null;

  const out: string[] = [];
  if (mod) out.push("Mod");
  if (ctrl) out.push("Ctrl");
  if (alt) out.push("Alt");
  if (shift) out.push("Shift");
  out.push(key);
  return out.join("+");
}

/** A whole VS Code key (`cmd+k cmd+s`) as a binding, or `null` when any chord of it cannot be. */
export function convertKey(key: string, mac: boolean): Binding | null {
  const chords = key.trim().split(/\s+/).filter(Boolean);
  if (chords.length === 0) return null;
  const out: string[] = [];
  for (const chord of chords) {
    const converted = convertChord(chord, mac);
    if (!converted) return null;
    out.push(converted);
  }
  return out.join(" ");
}

/**
 * VS Code's workbench commands → this app's, for the ones that are not a Monaco action (those map
 * through each command's own `monacoCommand`). Ids that do not exist in this build are ignored, so
 * the table can name commands an area adds later.
 */
export const WORKBENCH_COMMANDS: Record<string, string> = {
  "workbench.action.quickOpen": "editor.goToFile",
  "workbench.action.showCommands": "app.commandPalette",
  "workbench.action.openSettings": "app.settings",
  "workbench.action.openGlobalKeybindings": "app.keybindings",
  "workbench.action.toggleSidebarVisibility": "panel.sidebar",
  "workbench.action.terminal.toggleTerminal": "panel.terminal",
  "workbench.action.togglePanel": "panel.terminal",
  "workbench.action.terminal.new": "terminal.new",
  "workbench.action.files.save": "editor.save",
  "workbench.action.files.saveAll": "editor.saveAll",
  "workbench.action.files.newUntitledFile": "editor.newFile",
  "explorer.newFile": "editor.newFile",
  "explorer.newFolder": "editor.newFolder",
  "renameFile": "editor.renamePath",
  "deleteFile": "editor.deletePath",
  "workbench.action.closeActiveEditor": "editor.closeTab",
  "workbench.action.reopenClosedEditor": "editor.reopenClosed",
  "workbench.action.nextEditor": "editor.nextTab",
  "workbench.action.previousEditor": "editor.prevTab",
  "workbench.action.splitEditor": "editor.splitRight",
  "workbench.action.splitEditorDown": "editor.splitDown",
  "workbench.action.openRecent": "editor.openRecent",
  "workbench.action.findInFiles": "editor.findInProject",
  "workbench.action.gotoSymbol": "editor.goToSymbol",
  "workbench.action.gotoLine": "editor.goToLine",
  "workbench.action.navigateBack": "nav.back",
  "workbench.action.navigateForward": "nav.forward",
  "workbench.view.explorer": "editor.explorer",
  "workbench.view.scm": "git.openChanges",
  "workbench.action.chat.open": "chat.focusComposer",
  "workbench.panel.chat.view.copilot.focus": "chat.focusComposer",
  "workbench.action.debug.start": "editor.debug",
  "workbench.action.debug.continue": "debug.continue",
  "workbench.action.debug.stepOver": "debug.stepOver",
  "workbench.action.debug.stepInto": "debug.stepInto",
  "workbench.action.debug.stepOut": "debug.stepOut",
  "workbench.action.debug.stop": "debug.stop",
  "workbench.action.showAllSymbols": "editor.goToSymbol",
  "workbench.action.keybindingsReference": "app.shortcuts",
  "git.fetch": "git.fetch",
  "git.pull": "git.pull",
  "git.push": "git.push",
  "git.checkout": "branch.switcher",
  "editor.action.formatDocument": "editor.formatDocument",
};

/** The app command a VS Code command id stands for, or `null`. */
export function mapVsCodeCommand(command: string, catalog: readonly ShortcutCommand[]): ShortcutId | null {
  const known = new Set<string>(catalog.map((c) => c.id));
  const byTable = WORKBENCH_COMMANDS[command];
  if (byTable && known.has(byTable)) return byTable as ShortcutId;
  const byMonaco = catalog.find((c) => c.monacoCommand === command);
  return byMonaco ? byMonaco.id : null;
}

/**
 * The file as changes to this app's commands. Later entries win as in VS Code: a removal after an
 * addition of the same key takes it off again.
 */
export function planImport(entries: VsCodeEntry[], catalog: readonly ShortcutCommand[], mac: boolean): ImportPlan {
  const byId = new Map<ShortcutId, ImportChange>();
  const unmapped = new Set<string>();
  const unreadable = new Set<string>();
  for (const entry of entries) {
    const removal = entry.command.startsWith("-");
    const command = removal ? entry.command.slice(1) : entry.command;
    const id = mapVsCodeCommand(command, catalog);
    if (!id) {
      unmapped.add(command);
      continue;
    }
    const binding = convertKey(entry.key, mac);
    if (!binding) {
      unreadable.add(entry.key);
      continue;
    }
    const change = byId.get(id) ?? { id, add: [], remove: [] };
    if (removal) {
      change.add = change.add.filter((b) => b !== binding);
      if (!change.remove.includes(binding)) change.remove.push(binding);
    } else {
      change.remove = change.remove.filter((b) => b !== binding);
      if (!change.add.includes(binding)) change.add.push(binding);
    }
    byId.set(id, change);
  }
  return {
    changes: [...byId.values()].filter((c) => c.add.length > 0 || c.remove.length > 0),
    unmapped: [...unmapped].sort(),
    unreadable: [...unreadable],
  };
}

/** A command's keys after a change: what it had, less the removals, plus the additions. */
export function applyChange(current: readonly Binding[], change: ImportChange): Binding[] {
  const kept = current.filter((b) => !change.remove.includes(b));
  for (const binding of change.add) if (!kept.includes(binding)) kept.push(binding);
  return kept;
}
