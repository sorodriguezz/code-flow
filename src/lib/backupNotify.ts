import { listen } from "@tauri-apps/api/event";
import { notify } from "../state/notificationStore";
import { activeWorkspaceId, errorDetail, settingsButton } from "./notifyGaps";

/**
 * The scheduled backup, told when it starts failing and when it is back (`backup/auto.rs`). The
 * backend says so once per distinct cause, so an offline folder is one warning — regrouped under
 * `backupFailing` — and not one every half hour. Its button opens Ajustes › Copia de seguridad.
 */

const KEY = "backupFailing";

let started = false;

export function startBackupNotify(): void {
  if (started) return;
  started = true;
  const open = [settingsButton("backup")];
  void listen<{ error: string }>("backup:failing", ({ payload }) => {
    notify({
      source: "backups",
      workspaceId: activeWorkspaceId(),
      titleKey: "notifications.gaps.backupFailing",
      detail: errorDetail(payload.error),
      status: "warning",
      key: KEY,
      actions: open,
    });
  }).catch(() => {});
  void listen<{ path: string }>("backup:recovered", ({ payload }) => {
    notify({
      source: "backups",
      workspaceId: activeWorkspaceId(),
      titleKey: "notifications.gaps.backupRecovered",
      detail: payload.path || undefined,
      status: "info",
      key: KEY,
    });
  }).catch(() => {});
}
