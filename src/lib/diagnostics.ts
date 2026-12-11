import { invoke, pendingInvokes, setInvokeFailureReporter } from "./tauri/invoke";

/**
 * What the app knows about itself when something went wrong — and the way a webview's own errors
 * reach the app log.
 *
 * Until this existed a frontend error went to `console.error` and nowhere else: a render that threw
 * on somebody's machine left nothing in `codeflow.log`, which is the one file they can be asked for.
 * The backend owns the log, the scrubbing and the rate limit (`applog.rs`); this side only reports.
 */

/** Where "Report a problem" and "Documentation" go — the macOS menu's items use it too. */
export const REPO_URL = "https://github.com/sorodriguezz/code-flow";

/** Mirrors `AppDiagnostics` in `applog.rs`. */
export interface AppDiagnostics {
  version: string;
  os: string;
  osVersion: string;
  arch: string;
  locale: string | null;
  stateDir: string;
  logsDir: string;
}

export const appDiagnostics = () => invoke<AppDiagnostics>("app_diagnostics");

/** The text "Copy diagnostics" puts on the clipboard: build, system, and the log's last lines —
 *  scrubbed of secrets, with the home directory written as `~`. */
export const diagnosticsReport = () => invoke<string>("diagnostics_report");

/** Mirrors `LoggedProblem` in `applog.rs`: one error or warning the log recorded. */
export interface LoggedProblem {
  at: string;
  level: "error" | "warn";
  message: string;
}

/** The log's last errors and warnings, newest first — what Settings › About lists. */
export const diagnosticsProblems = () => invoke<LoggedProblem[]>("diagnostics_list_problems");

/** `THIRD-PARTY-NOTICES.md` as compiled into this build — the copy the licences require to travel
 *  with the app, not with the source. */
export const thirdPartyNotices = () => invoke<string>("third_party_notices");

/** A new GitHub issue with `body` filled in. Only what the caller puts in the body travels — never
 *  the log, which is the user's to paste or not. */
export function newIssueUrl(body: string): string {
  return `${REPO_URL}/issues/new?body=${encodeURIComponent(body)}`;
}

/** A thrown value, as one line: an `Error`'s message, a string as it is, anything else as JSON. */
export function describeThrown(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** The same message twice within this long is one report — a render loop throwing every frame
 *  would otherwise be one IPC call per frame. The backend budgets what reaches the file as well. */
const REPEAT_MS = 2000;
let last: { text: string; at: number } | null = null;

/** Sends one error to the app log. Never throws, never awaits anything a caller depends on. */
export function reportError(kind: string, error: unknown, detail?: string | null): void {
  const message = describeThrown(error);
  const now = Date.now();
  if (last && last.text === `${kind}:${message}` && now - last.at < REPEAT_MS) return;
  last = { text: `${kind}:${message}`, at: now };
  const stack = detail ?? (error instanceof Error ? error.stack : undefined) ?? null;
  void invoke<void>("log_frontend_error", { kind, message, detail: stack }).catch(() => {});
}

/**
 * Promises Monaco rejects and never catches itself, which say nothing went wrong:
 * - `Canceled` — a request superseded by the next keystroke or a disposed editor (VS Code's own
 *   error handler drops `isCancellationError` the same way).
 * - `Model not found` — the ⌘/Ctrl-hover preview of a definition in a file no editor has open:
 *   `goToDefinitionAtPosition` asks the model service for it, gets nothing, and the jump itself
 *   still works through `registerEditorOpener`. Matched by Monaco's frame, so the same message
 *   from anywhere else is still reported.
 * Each was ~one log line per hover or keystroke (user log, 2026-11-02).
 */
export function monacoNoise(reason: unknown): boolean {
  if (!(reason instanceof Error)) return false;
  if (reason.name === "Canceled" && reason.message === "Canceled") return true;
  return reason.message === "Model not found" && /monaco|_acquire|inMemoryTextModelService/.test(reason.stack ?? "");
}

/**
 * The browser's notice that a `ResizeObserver` callback resized something it observes, so one
 * round of notifications waits for the next frame. Nothing is lost and nothing is wrong; it is
 * raised as an `error` event with no error object, and was two in five of the «errors» of a real
 * log (2026-11-30), burying the ones that were.
 */
export function resizeObserverNoise(message: unknown): boolean {
  return typeof message === "string" && message.startsWith("ResizeObserver loop");
}

let installed = false;

/** The same traced problem again within this long is not written twice: a command that fails on
 *  every poll would otherwise fill the log with one line. */
const TRACE_REPEAT_MS = 5 * 60_000;
const TRACE_REMEMBERED = 200;
const traced = new Map<string, number>();

/**
 * Writes down a problem the app already handled — an error the user was shown, a command that
 * failed and was caught. Until 2.9.18 only *uncaught* errors reached the log, so the errors users
 * actually reported («it said it could not download») left nothing in the file they were asked for.
 *
 * Does nothing until [`installErrorReporting`] ran: a unit test that pushes an error toast must not
 * start calling the backend.
 */
export function traceProblem(kind: string, message: string, detail?: string | null): void {
  if (!installed || !message.trim()) return;
  const key = `${kind}:${message}`;
  const now = Date.now();
  const before = traced.get(key);
  if (before !== undefined && now - before < TRACE_REPEAT_MS) return;
  traced.delete(key);
  traced.set(key, now);
  if (traced.size > TRACE_REMEMBERED) traced.delete(traced.keys().next().value as string);
  void invoke<void>("log_frontend_error", { kind, message, detail: detail ?? null }).catch(() => {});
}

/** Commands whose failure is the log's own, or says nothing went wrong. `lsp_probe` is a question —
 *  "is this language server installed?" — and its rejection is the answer "no": every visit to
 *  Ajustes › Servidores de lenguaje wrote some forty ERROR lines for servers nobody installed. */
const UNTRACED_COMMANDS = new Set(["log_frontend_error", "lsp_probe"]);

/** A failed command, written down with its name — never its arguments, which carry the user's data. */
function traceFailedCommand(command: string, error: unknown): void {
  if (UNTRACED_COMMANDS.has(command)) return;
  const said = describeThrown(error);
  // A file that is not there, read to find out whether it is: the repository's optional
  // `.vscode/settings.json` and `extensions.json`, looked for on every project opened. The caller
  // treats "missing" as "none"; the log wrote it as an ERROR each time.
  if (command === "read_file_text" && MISSING_FILE.test(said)) return;
  traceProblem("command", `${command}: ${said}`);
}

/** How the backend says a file does not exist, on macOS, Linux and Windows. */
const MISSING_FILE = /os error 2\b|no longer exists|cannot find the (file|path) specified/i;

/** `console.error` also reaches the log: libraries and our own `catch` blocks say there what they
 *  say nowhere else. Not in development, where React's warnings arrive the same way. */
function traceConsoleErrors(): void {
  if (import.meta.env?.DEV) return;
  const original = console.error.bind(console);
  let inside = false;
  console.error = (...parts: unknown[]) => {
    original(...parts);
    if (inside) return;
    inside = true;
    try {
      const stack = parts.find((part): part is Error => part instanceof Error)?.stack ?? null;
      traceProblem("console", parts.map(describeThrown).join(" "), stack);
    } catch {
      // Nothing to write with.
    } finally {
      inside = false;
    }
  };
}

/**
 * Routes this window's errors to the app log: the uncaught ones and unhandled promise rejections,
 * and the handled ones too — every command that fails, every error toast (`toastStore`), every
 * `console.error`. Called once from each entry (`main.tsx`, `satellite.tsx`); the console still
 * gets them as before.
 */
export function installErrorReporting(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("error", (event) => {
    if (!event.error && resizeObserverNoise(event.message)) return;
    const where = event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : null;
    reportError("error", event.error ?? event.message, (event.error as Error | undefined)?.stack ?? where);
  });
  window.addEventListener("unhandledrejection", (event) => {
    if (monacoNoise(event.reason)) {
      event.preventDefault();
      return;
    }
    reportError("unhandledrejection", event.reason);
  });
  setInvokeFailureReporter(traceFailedCommand);
  traceConsoleErrors();
  watchLongTasks();
}

/** A task on the webview's thread this long is a freeze the user feels. */
const LONG_TASK_MS = 500;

/**
 * Writes each long task of this webview to the app log, with the commands still waiting for an
 * answer and the tabs on screen — so a freeze says whether the page itself was busy (a render, an
 * xterm) and what was going on around it. The backend side is `slow.rs` (the main thread and sync
 * commands). Chromium (WebView2) reports long tasks; WebKit does not, and this then does nothing.
 */
function watchLongTasks(): void {
  if (typeof PerformanceObserver === "undefined" || !PerformanceObserver.supportedEntryTypes?.includes("longtask")) return;
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.duration < LONG_TASK_MS) continue;
        const tabs = [...document.querySelectorAll('[role="tab"][aria-selected="true"]')]
          .map((tab) => tab.textContent?.trim())
          .filter(Boolean)
          .join(" › ");
        const pending = pendingInvokes(entry.startTime + entry.duration);
        reportError("slow", `long task ${Math.round(entry.duration)} ms`, `tabs: ${tabs || "—"} · waiting: ${pending.join(", ") || "nothing"}`);
      }
    }).observe({ type: "longtask", buffered: false });
  } catch {
    // An observer the webview refuses: nothing to watch with.
  }
}
