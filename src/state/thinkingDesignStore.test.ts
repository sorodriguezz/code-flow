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
const PREFERENCE_TEST = "keeps the original design when accessories are toggled or synced from another window";

it(PREFERENCE_TEST, async () => {
  storage.rows[DESIGN_KEY] = DESIGN;
  const store = useThinkingDesignStore.getState();
  await store.init();
  const initial = useThinkingDesignStore.getState();
  expect(initial.design).toBe(DESIGN);
  expect(initial.accessories).toBe(false);
  await initial.setAccessories(true);
  expect(storage.rows[ACCESSORIES_KEY]).toBe(ENABLED);
  const updated = useThinkingDesignStore.getState();
  expect(updated.design).toBe(DESIGN);
  expect(updated.accessories).toBe(true);
  storage.rows[ACCESSORIES_KEY] = DISABLED;
  await storage.reload?.();
  const synced = useThinkingDesignStore.getState();
  expect(synced.accessories).toBe(false);
  expect(synced.design).toBe(DESIGN);
});
