import { describe, expect, it, vi } from "vitest";

vi.mock("./tauri/commands", () => ({ getSettings: vi.fn(async () => ({})), setSetting: vi.fn(async () => {}) }));
vi.mock("./settingsSync", () => ({ watchSettings: () => () => {} }));
vi.mock("../state/preferencesStore", () => {
  const state = { notificationFocusManual: false, notificationFocusAuto: false };
  const usePreferencesStore = Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state });
  return { usePreferencesStore };
});

import { focusActive, readFocusSchedule, useFocusStore } from "./notificationFocus";
import { useNoticeAppearanceStore } from "../state/noticeAppearanceStore";

describe("focus on a schedule", () => {
  it("counts inside its hours even with the automatic switch off, and stops outside them", async () => {
    await useNoticeAppearanceStore.getState().setBehavior({ focusSchedule: { on: true, from: "22:00", to: "08:00" } });
    readFocusSchedule(new Date(2026, 11, 12, 23, 15));
    expect(useFocusStore.getState().reasons).toContain("schedule");
    expect(focusActive()).toBe(true);
    readFocusSchedule(new Date(2026, 11, 12, 12, 0));
    expect(focusActive()).toBe(false);
  });

  it("leaves the other automatic reasons to the automatic switch", () => {
    useFocusStore.setState({ reasons: ["call"] });
    expect(focusActive()).toBe(false);
    useFocusStore.setState({ reasons: [] });
  });
});
