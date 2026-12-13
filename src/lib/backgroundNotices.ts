import { isMainWindow } from "./windowIdentity";
import { registerSettingsAction } from "./notifyGaps";

/**
 * Starts the listeners that file notifications for work running behind every screen — a container
 * that crashed, a training run or an evaluation that ended, a scheduled backup that keeps failing —
 * once, in the main window, whatever pane is open. Each lived inside the pane that showed it, and
 * said nothing when that pane was closed.
 *
 * Loaded lazily: nothing here is needed for the first paint, and the modules behind it are heavy.
 */
let started = false;

export function startBackgroundNotices(): void {
  if (started || !isMainWindow() || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  started = true;
  registerSettingsAction();
  void import("./containers/watchNotify").then((m) => m.startContainerWatchNotify()).catch(() => {});
  void import("./learningNotify").then((m) => m.startLearningNotify()).catch(() => {});
  void import("../state/evalStore").then((m) => m.ensureEvalFeed()).catch(() => {});
  void import("./backupNotify").then((m) => m.startBackupNotify()).catch(() => {});
}
