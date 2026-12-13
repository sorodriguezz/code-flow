import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
const language = { current: "en" };
vi.mock("./languageStore", () => ({ useLanguageStore: { getState: () => ({ language: language.current }) } }));

import { MAX_TOASTS, pushFailureToast, useToastStore } from "./toastStore";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const last = () => {
  const { toasts } = useToastStore.getState();
  return toasts[toasts.length - 1]!;
};

describe("toastStore", () => {
  beforeEach(async () => {
    useToastStore.setState({ toasts: [] });
    language.current = "en";
    // The language store is bound on the first toast; let it land before asserting on wording.
    useToastStore.getState().pushToast("warm-up", "warning");
    await settle();
    useToastStore.setState({ toasts: [] });
  });

  it("says a raw error in plain words, in the UI's language, and keeps the original as the detail", () => {
    useToastStore.getState().pushToast("fatal: unable to access 'https://x/': Could not resolve host: x");
    expect(last()).toMatchObject({ type: "error", message: expect.stringMatching(/^The server couldn't be found/) });
    expect(last().detail).toContain("Could not resolve host");

    language.current = "es";
    useToastStore.getState().pushToast("connect ECONNREFUSED 127.0.0.1:5432", "warning");
    expect(last().message).toMatch(/^El servidor rechazó la conexión/);
  });

  it("keeps no detail for a message no rule rewrote, and never rewrites a success", () => {
    useToastStore.getState().pushToast("Error: something odd");
    expect(last()).toMatchObject({ message: "something odd" });
    expect(last().detail).toBeUndefined();
    useToastStore.getState().pushToast("Permission denied", "success");
    expect(last().message).toBe("Permission denied");
  });

  it("puts the app's own words in front of the plain reason", () => {
    pushFailureToast("Couldn't save", new Error("EACCES: permission denied, open '/etc/x'"));
    expect(last().message).toMatch(/^Couldn't save: There's no permission/);
    expect(last().detail).toBe("EACCES: permission denied, open '/etc/x'");
  });

  it("holds at most the newest toasts, so a window that draws none cannot grow without end", () => {
    for (let i = 0; i < MAX_TOASTS + 15; i++) useToastStore.getState().pushToast(`n${i}`, "info");
    const { toasts } = useToastStore.getState();
    expect(toasts).toHaveLength(MAX_TOASTS);
    expect(toasts[toasts.length - 1]?.message).toBe(`n${MAX_TOASTS + 14}`);
  });
});
