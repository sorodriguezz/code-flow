import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A satellite closes through one listener that asks every guard and then has Rust retire the window
 * (hide, then destroy) — never a `destroy()` straight from the page, which can crash WebKit on macOS.
 */

const listeners = new Map<string, () => Promise<void>>();
const destroy = vi.fn(async () => {});
const invoke = vi.fn(async (_cmd: string) => {});

vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string) => invoke(cmd) }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    label: "sat-app-api_database",
    listen: async (event: string, handler: () => Promise<void>) => {
      listeners.set(event, handler);
      return () => listeners.delete(event);
    },
    destroy,
  }),
}));
vi.mock("./windowIdentity", () => ({ WINDOW: { main: false } }));

const { onWindowClosing, resetWindowCloseForTests, startWindowClose } = await import("./windowClose");

const requestClose = async () => {
  const handler = listeners.get("tauri://close-requested");
  if (!handler) throw new Error("not listening");
  await handler();
};

beforeEach(() => {
  resetWindowCloseForTests();
  listeners.clear();
  invoke.mockReset();
  invoke.mockImplementation(async () => {});
  destroy.mockClear();
  startWindowClose();
});

describe("windowClose", () => {
  it("retires the window through Rust once every guard agrees", async () => {
    const order: string[] = [];
    onWindowClosing(async () => {
      order.push("first");
    });
    onWindowClosing(() => {
      order.push("second");
      return true;
    });
    await requestClose();
    expect(order).toEqual(["first", "second"]);
    expect(invoke).toHaveBeenCalledWith("window_retire");
    expect(destroy).not.toHaveBeenCalled();
  });

  it("keeps the window when a guard says no, and closes on the next request once it agrees", async () => {
    let allow = false;
    const later = vi.fn();
    onWindowClosing(() => allow);
    onWindowClosing(later);
    await requestClose();
    expect(invoke).not.toHaveBeenCalled();
    expect(later).not.toHaveBeenCalled();
    allow = true;
    await requestClose();
    expect(invoke).toHaveBeenCalledWith("window_retire");
  });

  it("keeps the window when a guard throws", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    onWindowClosing(() => {
      throw new Error("disk full");
    });
    await requestClose();
    expect(invoke).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("treats a second request while the first is asking as the same close", async () => {
    let release: () => void = () => {};
    onWindowClosing(() => new Promise<void>((resolve) => (release = resolve)));
    const first = requestClose();
    await requestClose();
    release();
    await first;
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("falls back to destroying when the backend lacks the command", async () => {
    invoke.mockImplementation(async () => {
      throw new Error("unknown command");
    });
    await requestClose();
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("stops asking a guard once it is removed", async () => {
    const guard = vi.fn(() => false);
    const remove = onWindowClosing(guard);
    remove();
    await requestClose();
    expect(guard).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("window_retire");
  });
});
