import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}), emit: () => Promise.resolve() }));

import { SHORTCUT_BY_ID } from "./shortcuts";
import { VIEW_ITEMS, viewRowKeys, viewShortcutId } from "./paletteItems";

describe("palette view rows → shortcut ids", () => {
  it("maps every view row to a real shortcut, or to none (toolbox and containers only)", () => {
    for (const row of VIEW_ITEMS) {
      const id = viewShortcutId(row.id, row.workspace);
      if (id) expect(SHORTCUT_BY_ID.has(id)).toBe(true);
      else expect(["toolbox", "containers"]).toContain(row.id);
    }
  });

  it("splits the API tab's two halves", () => {
    expect(viewShortcutId("api", "requests")).toBe("view.api");
    expect(viewShortcutId("api", "database")).toBe("view.database");
  });

  it("shows the view's own key when it has one, and otherwise the key that reaches it by position", () => {
    expect(viewRowKeys("graph", undefined, { "view.graph": ["Mod+Shift+9"] })?.slice(-1)[0]).toBe("9");
    // No key of its own (the default since 3.0.13): the first repository tab is ⌘1 / Ctrl+1.
    expect(viewRowKeys("graph", undefined, {})?.slice(-1)[0]).toBe("1");
    // A cleared positional key leaves the row without one.
    expect(viewRowKeys("graph", undefined, { "tab.1": null })).toBeUndefined();
  });
});
