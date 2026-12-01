import { invoke as tauriInvoke, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";

type InvokeObserver = (command: string, args: Record<string, unknown>, ok: boolean, result: unknown) => void;

let observer: InvokeObserver | null = null;

/** Observes this window's application commands without replacing Tauri's read-only IPC internals. */
export function setInvokeObserver(next: InvokeObserver | null): void {
  observer = next;
}

type FailureReporter = (command: string, error: unknown) => void;

let failureReporter: FailureReporter | null = null;

/** Who hears of every command that fails in this window — the app log, once error reporting is
 *  installed (`lib/diagnostics.ts`). A caller that catches the failure still decides what the user
 *  sees; this only makes sure the failure is written down. */
export function setInvokeFailureReporter(next: FailureReporter | null): void {
  failureReporter = next;
}

/** The commands of this window still waiting for an answer, and when each was asked — what a long
 *  task in the webview is reported beside (`lib/diagnostics.ts`), names only. */
const inFlight = new Map<number, { command: string; at: number }>();
let nextCall = 0;

/** `command (1234 ms)` for each command still running, oldest first. */
export function pendingInvokes(now = performance.now()): string[] {
  return [...inFlight.values()].map(({ command, at }) => `${command} (${Math.round(now - at)} ms)`);
}

/** The public Tauri API, with best-effort observation that cannot alter the caller's outcome. */
export function invoke<T>(...parameters: [command: string, args?: InvokeArgs, options?: InvokeOptions]): Promise<T> {
  const pending = tauriInvoke<T>(...parameters);
  const [command, args] = parameters;
  const call = nextCall++;
  inFlight.set(call, { command, at: performance.now() });
  const settle = () => void inFlight.delete(call);
  void pending.then(settle, (error: unknown) => {
    settle();
    try {
      failureReporter?.(command, error);
    } catch {
      // Writing a failure down must never become a second one.
    }
  });
  const watching = observer;
  if (watching && !command.startsWith("plugin:")) {
    const plain = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
    const notify = (ok: boolean, result: unknown) => {
      try {
        watching(command, plain, ok, result);
      } catch {
        // Statistics must never reject a successful command or create an unhandled rejection.
      }
    };
    void pending.then((result) => notify(true, result), () => notify(false, undefined));
  }
  return pending;
}
