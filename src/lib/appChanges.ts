import { listen } from "@tauri-apps/api/event";

/**
 * A write a chat's model made in another app (`app_call` / `app_run` → `app_gateway::announce_change`):
 * the app whose records it changed re-reads them now instead of at the next workspace switch.
 *
 * Told, never polled — one event per write, a burst already folded into one by the backend. Notes,
 * diagrams, designs and database connections keep their own events; this is the rest, by the
 * catalogue's area and the command's name.
 */
export type AppChange = { area: string; command: string; workspaceId?: string | null; id?: string | null };

type Watcher = { area: string; handler: (change: AppChange) => void };

const watchers: Watcher[] = [];
let started = false;

/** Calls `handler` for each change announced in `area`. One listener for every app. */
export function onAppChanged(area: string, handler: (change: AppChange) => void): void {
  watchers.push({ area, handler });
  if (started) return;
  started = true;
  // Outside Tauri (tests, the browser preview) `listen` rejects: nothing to hear there.
  void listen<AppChange>("app:changed", ({ payload }) => {
    for (const watcher of watchers) {
      if (watcher.area !== payload.area) continue;
      try {
        watcher.handler(payload);
      } catch {
        // One app's re-read failing is no reason to skip the next one's.
      }
    }
  }).catch(() => {
    started = false;
  });
}

/** Whether the change is for the workspace `current` shows. A change without one (a model's call
 *  made outside a workspace) is taken as this one's: a re-read costs one query, and missing it leaves
 *  the record out of sight. */
export function isForWorkspace(change: AppChange, current: string | null): current is string {
  return !!current && (!change.workspaceId || change.workspaceId === current);
}
