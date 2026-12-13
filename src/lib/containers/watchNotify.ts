import { listen } from "@tauri-apps/api/event";
import { notify } from "../../state/notificationStore";
import { useContainersStore } from "../../state/containersStore";
import { activeWorkspaceId } from "../notifyGaps";

/**
 * What the engines' event streams (`containers/watch.rs`) say that is news on its own: a container
 * that died by itself or was killed for memory, and an engine whose stream went away under it.
 *
 * Listened to in the main window only — the events reach every window, and two listeners would
 * file each crash twice. The streams run while Contenedores is on screen (in any window), so this
 * is the user being told about a crash behind another window, or with the app hidden.
 */

interface DiedEvent {
  runtime: string;
  context: string | null;
  id: string;
  name: string;
  exitCode: number | null;
  oom: boolean;
}

interface WatchEndedEvent {
  runtime: string;
  context: string | null;
  lost?: boolean;
}

const engineName = (runtime: string): string => useContainersStore.getState().runtimes.find((r) => r.id === runtime)?.provider || runtime;

let started = false;

export function startContainerWatchNotify(): void {
  if (started) return;
  started = true;
  void listen<DiedEvent>("containers:died", ({ payload }) => {
    notify({
      source: "containers",
      workspaceId: activeWorkspaceId(),
      titleKey: payload.oom ? "notifications.gaps.containerOom" : "notifications.gaps.containerDied",
      params: { name: payload.name },
      detail: payload.oom ? engineName(payload.runtime) : `${engineName(payload.runtime)} — exit ${payload.exitCode ?? "?"}`,
      status: "error",
      target: { view: "containers" },
      key: `containerDied:${payload.id}`,
    });
  }).catch(() => {});
  void listen<WatchEndedEvent>("containers:watch-ended", ({ payload }) => {
    // A stream that never got going is the panel's to retry; only one that ran and then closed
    // means the engine went away.
    if (!payload.lost) return;
    notify({
      source: "containers",
      workspaceId: activeWorkspaceId(),
      titleKey: "notifications.gaps.engineLost",
      params: { name: engineName(payload.runtime) },
      detail: payload.context ?? undefined,
      status: "warning",
      target: { view: "containers" },
      key: `engineLost:${payload.runtime}`,
    });
  }).catch(() => {});
}
