import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { command: string; args: Record<string, unknown> }[] = [];
let fail: ((command: string) => unknown) | null = null;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    const error = fail?.(command);
    if (error !== undefined) throw error;
    return null;
  },
}));

const logged = () => calls.filter((call) => call.command === "log_frontend_error").map((call) => call.args);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * The errors the app handles reach the log too — but only once error reporting is installed, so a
 * unit test elsewhere that pushes an error toast never starts calling the backend.
 */
describe("tracing handled problems", () => {
  beforeEach(() => {
    calls.length = 0;
    fail = null;
    vi.resetModules();
    // Error reporting only installs in a window; the tests run without a DOM.
    vi.stubGlobal("window", { addEventListener: () => {} });
  });

  it("writes nothing before error reporting is installed", async () => {
    const { useToastStore } = await import("../state/toastStore");
    useToastStore.getState().pushToast("fatal: not a git repository", "error");
    await settle();
    expect(logged()).toEqual([]);
  });

  it("writes an error toast once, and not a success", async () => {
    const { installErrorReporting } = await import("./diagnostics");
    const { useToastStore } = await import("../state/toastStore");
    installErrorReporting();
    useToastStore.getState().pushToast("The download ended early", "error");
    useToastStore.getState().pushToast("The download ended early", "error");
    useToastStore.getState().pushToast("Saved", "success");
    await settle();
    expect(logged()).toEqual([{ kind: "toast", message: "The download ended early", detail: null }]);
  });

  it("writes a failed command by its name, without its arguments", async () => {
    const { installErrorReporting } = await import("./diagnostics");
    const { invoke } = await import("./tauri/invoke");
    installErrorReporting();
    fail = (command) => (command === "tickets_detail" ? "401 Unauthorized" : undefined);
    await expect(invoke("tickets_detail", { ticket: { title: "private words" } })).rejects.toBe("401 Unauthorized");
    await settle();
    expect(logged()).toEqual([{ kind: "command", message: "tickets_detail: 401 Unauthorized", detail: null }]);
  });

  it("does not report the log's own failure, which would loop", async () => {
    const { installErrorReporting, reportError } = await import("./diagnostics");
    installErrorReporting();
    fail = (command) => (command === "log_frontend_error" ? "disk full" : undefined);
    reportError("error", new Error("boom"));
    await settle();
    expect(logged()).toHaveLength(1);
  });
});
