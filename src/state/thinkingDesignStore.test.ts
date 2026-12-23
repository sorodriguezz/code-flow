import { expect, it, vi } from "vitest";
import { useThinkingDesignStore } from "./thinkingDesignStore";

const storage = vi.hoisted(() => ({
  rows: {} as Record<string, string>,
  reload: undefined as (() => Promise<void>) | undefined,
}));

vi.mock("../lib/tauri/commands", () => ({
  getSettings: async () => storage.rows,
  setSetting: async (key: string, value: string) => {
    storage.rows[key] = value;
  },
}));

vi.mock("../lib/settingsSync", () => ({
  watchSettings: (_keys: string[], reload: () => Promise<void>) => {
    storage.reload = reload;
  },
}));

const DESIGN_KEY = "ai_thinking_design";
const ACCESSORIES_KEY = "ai_thinking_accessories";
const DESIGN = "crab";
const DISABLED = "off";
const ENABLED = "on";
const PREFERENCE_TEST = "shows a head whatever was picked before, and leaves that row as it was";

it(PREFERENCE_TEST, async () => {
  storage.rows[DESIGN_KEY] = DESIGN;
  const store = useThinkingDesignStore.getState();
  await store.init();
  const initial = useThinkingDesignStore.getState();
  expect(initial.design).toBe("head");
  expect(initial.accessories).toBe(false);
  await initial.setAccessories(true);
  expect(storage.rows[ACCESSORIES_KEY]).toBe(ENABLED);
  const updated = useThinkingDesignStore.getState();
  expect(updated.design).toBe("head");
  expect(updated.accessories).toBe(true);
  storage.rows[ACCESSORIES_KEY] = DISABLED;
  await storage.reload?.();
  const synced = useThinkingDesignStore.getState();
  expect(synced.accessories).toBe(false);
  expect(storage.rows[DESIGN_KEY]).toBe(DESIGN);
});

it("keeps the head and its colour, and reads anything it does not know as the default", async () => {
  await useThinkingDesignStore.getState().setHead("dome");
  await useThinkingDesignStore.getState().setHeadColor("teal");
  await storage.reload?.();
  expect(useThinkingDesignStore.getState()).toMatchObject({ head: "dome", headColor: "teal" });
  storage.rows.ai_thinking_head = "square";
  storage.rows.ai_thinking_head_color = "beige";
  await storage.reload?.();
  expect(useThinkingDesignStore.getState()).toMatchObject({ head: "big", headColor: null });
});
