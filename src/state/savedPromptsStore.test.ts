import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ rows: {} as Record<string, string>, failRead: false }));
vi.mock("../lib/tauri/commands", () => ({
  getSetting: async (key: string) => {
    if (db.failRead) throw new Error("locked");
    return db.rows[key] ?? null;
  },
  setSetting: async (key: string, value: string) => void (db.rows[key] = value),
}));
vi.mock("../lib/settingsSync", () => ({ watchSettings: () => {} }));

import { MAX_SAVED_PROMPTS } from "../lib/savedPrompts";
import { useSavedPromptsStore } from "./savedPromptsStore";

const key = "chat_prompts:w";
const names = () => (JSON.parse(db.rows[key]) as { name: string }[]).map((p) => p.name);
const store = () => useSavedPromptsStore.getState();

beforeEach(() => {
  db.failRead = false;
  db.rows = { [key]: JSON.stringify([{ name: "a", text: "A", savedAt: 1 }, { name: "b", text: "B", savedAt: 2 }]) };
  useSavedPromptsStore.setState({ byWorkspace: {} });
});

describe("savedPromptsStore", () => {
  it("keeps the stored prompts when saving before the list was ever read", async () => {
    expect(await store().save("w", "c", "C")).toBe("ok");
    expect(names()).toEqual(["c", "a", "b"]);
  });

  it("writes nothing when the stored list cannot be read", async () => {
    const before = db.rows[key];
    db.failRead = true;
    expect(await store().save("w", "c", "C")).toBe("failed");
    expect(await store().remove("w", "a")).toBeNull();
    expect(db.rows[key]).toBe(before);
  });

  it("keeps both of two saves made at once", async () => {
    await Promise.all([store().save("w", "c", "C"), store().save("w", "d", "D")]);
    expect(names().sort()).toEqual(["a", "b", "c", "d"]);
  });

  it("only writes over a name when told to", async () => {
    expect(await store().save("w", "a", "new")).toBe("taken");
    expect(await store().save("w", "a", "new", true)).toBe("ok");
    expect(await store().saveNew("w", "a", "third")).toEqual({ outcome: "ok", name: "a-2" });
    expect(names()).toEqual(["a-2", "a", "b"]);
  });

  it("refuses one more than fits instead of dropping the oldest", async () => {
    db.rows[key] = JSON.stringify(Array.from({ length: MAX_SAVED_PROMPTS }, (_, i) => ({ name: `p${i}`, text: "x" })));
    expect(await store().save("w", "extra", "x")).toBe("full");
    expect(names()).toHaveLength(MAX_SAVED_PROMPTS);
  });

  it("edits in place and refuses another prompt's name", async () => {
    expect(await store().edit("w", "b", "c", "C")).toBe("ok");
    expect(names()).toEqual(["a", "c"]);
    expect(await store().edit("w", "c", "a", "C")).toBe("taken");
    expect(names()).toEqual(["a", "c"]);
  });

  it("puts a deleted prompt back where it was", async () => {
    const removed = await store().remove("w", "a");
    expect(names()).toEqual(["b"]);
    expect(await store().restore("w", removed!)).toBe("ok");
    expect(names()).toEqual(["a", "b"]);
  });
});
