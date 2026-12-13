import { create } from "zustand";
import * as api from "../lib/tauri/services";
import { getSetting, setSetting } from "../lib/tauri/commands";
import { isMainWindow } from "../lib/windowIdentity";
import { pushErrorToast } from "./toastStore";
import { disownTerminalBacklog, useTerminalStore } from "./terminalStore";
import { notify, registerNotificationAction } from "./notificationStore";
import { translate } from "./languageStore";
import { windowVisible } from "../lib/notifyGaps";
import { useWorkspaceStore } from "./workspaceStore";
import { mockStartWithServices } from "../lib/tauri/mockCommands";
import type { ServiceGroup, ServiceRow, ServiceRuntime, ServiceStatus } from "../types/services";

/**
 * The Services workspace: what is defined here, and what the supervisor says is running.
 *
 * # Nothing is decided here any more
 *
 * This store used to *be* the executor — dependency order, readiness gates, restarts — on the
 * argument that the log gate needs the output and the output streams into the webview. Everything
 * that went wrong with it went wrong because a webview cannot see processes: stopping killed one
 * process of a tree and left the rest holding the port, "the command finishes" passed the moment the
 * command *started* because no exit code ever arrived, and a port could be probed but never found.
 * All of that is `services/supervisor.rs` now. What is left here is the definitions (CRUD), the
 * verbs (start/stop/restart — a service, or a group), and a mirror of the supervisor's state fed by
 * `services:runtime` events.
 *
 * # The mirror spans workspaces
 *
 * `services` holds one workspace's definitions, because that is what a service belongs to. `runtime`
 * holds every service the supervisor knows, whichever workspace it lives in — a `docker compose up`
 * does not stop because you looked at another workspace, and the status bar and the dock's "running
 * elsewhere" section are built from this map for exactly that reason. Each entry carries its own
 * name and workspace, so it can be drawn after its list is gone.
 *
 * # Main window only
 *
 * Services are drawn in the main window — its dock and its status bar — and nowhere else (see
 * `ServicesDock`), so only that window subscribes. The supervisor would not mind another listener;
 * there is simply nothing to draw.
 */

/** How the list remembers its ungrouped section folded. Every other section is remembered by its
 *  group's id, a UUID, which this cannot collide with. */
export const UNGROUPED_KEY = "ungrouped";

const collapsedKey = (workspaceId: string) => `services_collapsed_groups:${workspaceId}`;

interface ServicesState {
  services: ServiceRow[];
  groups: ServiceGroup[];
  /** Live state per service id, every workspace. Absent means stopped and never started. */
  runtime: Record<string, ServiceRuntime>;
  loading: boolean;
  /**
   * The sections of the list folded away, per workspace: a group's id, or {@link UNGROUPED_KEY}.
   *
   * Here and persisted rather than in the list's own state, because the list unmounts whenever the
   * dock closes, shows the terminals or another app takes the window — and every group coming back
   * unfolded was the complaint (2026-10-02). Read from settings on a workspace's first `load` and
   * never again that session: a later `load` (a delete re-reads the list) would otherwise race the
   * write of a fold made a moment before it.
   */
  collapsedByWorkspace: Record<string, string[]>;

  load: (workspaceId: string) => Promise<void>;
  /** Folds one section of a workspace's list, or unfolds it. */
  toggleCollapsed: (workspaceId: string, key: string) => void;

  add: (service: ServiceRow) => Promise<ServiceRow | null>;
  save: (service: ServiceRow) => Promise<boolean>;
  remove: (id: string) => Promise<void>;
  addGroup: (workspaceId: string, name: string) => Promise<ServiceGroup | null>;
  renameGroup: (id: string, name: string) => Promise<void>;
  removeGroup: (id: string) => Promise<void>;

  /** Brings one service up, and everything it waits for — pressing play on the API means "make the
   *  API work", which includes its database. */
  start: (id: string) => Promise<void>;
  /** The same in debug mode: Node's inspector open, the debugger attached to the program, and the
   *  editor's breakpoints live — IntelliJ's Debug beside its Run. Kept on a restart. */
  debug: (id: string) => Promise<void>;
  /** Stops one service. Its dependents are left alone: stopping the database under a running API is
   *  a thing people do on purpose, to watch what the API does about it. */
  stop: (id: string) => Promise<void>;
  restart: (id: string) => Promise<void>;
  /** A whole group, in dependency order — `null` is the ungrouped ones. */
  startGroup: (groupId: string | null) => Promise<void>;
  /** A whole group, dependents first, the way it came up reversed. */
  stopGroup: (groupId: string | null) => Promise<void>;
  restartGroup: (groupId: string | null) => Promise<void>;

  runtimeOf: (id: string) => ServiceRuntime | undefined;
}

/**
 * Restarts in a row after which a service is said to be crash-looping. One restart is the supervisor
 * doing its job; the third is a service that is not going to come up by itself.
 */
const CRASH_LOOP_RESTARTS = 3;
/** The button on a service's crash: the services are a panel of the dock, which no target names. */
const OPEN_SERVICES_ACTION = "services.open";

/** The services panel is on screen: the dock open on it, the window visible. */
const servicesOnScreen = () => {
  const dock = useTerminalStore.getState();
  return windowVisible() && dock.panelOpen && dock.dockView === "services";
};

/** Why it failed, in the words the panel's banner uses (`serviceBits.explain`). */
function failureWords(runtime: ServiceRuntime): string {
  const code = runtime.exitCode === null ? "?" : String(runtime.exitCode);
  if (runtime.status === "restarting") return translate("services.why.restarting", { attempt: String(runtime.restarts), code });
  switch (runtime.error) {
    case "gateTimedOut":
      return translate("services.why.gateTimedOut");
    case "exitedBeforeReady":
      return translate("services.why.exitedBeforeReady", { code });
    case "spawn":
      return runtime.detail ? translate("services.why.spawnDetail", { detail: runtime.detail }) : translate("services.why.spawn");
    default:
      return translate("services.why.exited", { code });
  }
}

/**
 * A service that fell over by itself — failed, or restarting again and again — is told once per fall:
 * on the change into it, never on every repeat of the same state. One that failed because a
 * dependency did is that dependency's news, filed already.
 */
function announceCrash(previous: ServiceRuntime | undefined, runtime: ServiceRuntime): void {
  const failedNow = runtime.status === "failed" && previous?.status !== "failed";
  const looping = runtime.status === "restarting" && runtime.restarts >= CRASH_LOOP_RESTARTS && (previous?.restarts ?? 0) < CRASH_LOOP_RESTARTS;
  if (!failedNow && !looping) return;
  if (runtime.error === "dependencyFailed" || runtime.error === "dependencyStopped") return;
  notify({
    source: "services",
    workspaceId: runtime.workspaceId,
    titleKey: looping ? "notifications.gaps.serviceCrashLoop" : "notifications.gaps.serviceFailed",
    params: { name: runtime.name },
    detail: `${runtime.name} — ${failureWords(runtime)}`,
    status: "error",
    key: `serviceCrash:${runtime.id}`,
    actions: [{ id: OPEN_SERVICES_ACTION, labelKey: "notifications.gaps.openServices", primary: true }],
    seenHere: servicesOnScreen(),
  });
}

let syncStarted = false;
/** Services already re-read for, so a definition that is truly gone (deleted while running) costs
 *  one read and not one per event. */
const rereadFor = new Set<string>();

/**
 * A service of the open workspace the list does not know, running: defined by something other than
 * this window — a chat's model, the CLI — so the list is re-read and it shows up where it runs,
 * rather than only in the status bar until the next reload.
 */
function rereadIfUnknown(runtime: ServiceRuntime): void {
  const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
  if (!workspaceId || runtime.workspaceId !== workspaceId || rereadFor.has(runtime.id)) return;
  if (useServicesStore.getState().services.some((s) => s.id === runtime.id)) return;
  rereadFor.add(runtime.id);
  void useServicesStore.getState().load(workspaceId);
}

/**
 * Starts mirroring the supervisor, if this window has not already.
 *
 * Called by everything that draws runtime state — the dock and the status bar — rather than only by
 * the dock's first load: a webview that reloads with the panel closed would otherwise show no
 * running services in the status bar until somebody opened the panel, while they ran regardless.
 */
export function ensureServicesSync(): void {
  startSync();
}

/**
 * Subscribes to the supervisor, then asks it for everything it already knows.
 *
 * In that order so nothing falls between the two — and a seed answer that lands *after* an event
 * about the same service is the older of the two, so it does not overwrite it.
 */
function startSync(): void {
  if (syncStarted || !isMainWindow()) return;
  syncStarted = true;
  registerNotificationAction(OPEN_SERVICES_ACTION, () => useTerminalStore.getState().showDock("services"));
  const fresh = new Set<string>();
  // The debugger lives in the editor's store, which owns the breakpoints; it decides whether the
  // inspector is the program's (and not `pnpm`'s) and attaches.
  void api.onServiceInspector((announced) => {
    void import("./debugStore").then(({ useDebugStore }) =>
      useDebugStore.getState().attachService(announced.serviceId, announced.wsUrl, announced.cwd),
    );
  });
  void api.onServiceRuntime((runtime) => {
    fresh.add(runtime.id);
    if (runtime.sessionId) disownTerminalBacklog(runtime.sessionId);
    const previous = useServicesStore.getState().runtime[runtime.id];
    useServicesStore.setState((s) => ({ runtime: { ...s.runtime, [runtime.id]: runtime } }));
    announceCrash(previous, runtime);
    rereadIfUnknown(runtime);
  });
  void api
    .servicesRuntime()
    .then((all) => {
      const seeded: Record<string, ServiceRuntime> = {};
      for (const runtime of all) {
        if (fresh.has(runtime.id)) continue;
        if (runtime.sessionId) disownTerminalBacklog(runtime.sessionId);
        seeded[runtime.id] = runtime;
      }
      useServicesStore.setState((s) => ({ runtime: { ...seeded, ...s.runtime } }));
    })
    .catch((err: unknown) => pushErrorToast(String(err)));
}

/** A workspace's folded sections as last saved. Nothing saved, or a row that does not parse, is
 *  "everything open" — the list's state before anyone folded anything. */
async function loadCollapsed(workspaceId: string): Promise<string[]> {
  try {
    const parsed: unknown = JSON.parse((await getSetting(collapsedKey(workspaceId))) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === "string") : [];
  } catch {
    return [];
  }
}

/** Runs one of the supervisor's verbs, turning a refusal into a toast rather than an unhandled
 *  rejection. */
async function attempt(work: Promise<void>): Promise<void> {
  try {
    await work;
  } catch (err) {
    pushErrorToast(String(err));
  }
}

export const useServicesStore = create<ServicesState>((set, get) => {
  const membersOf = (groupId: string | null) =>
    get()
      .services.filter((s) => s.group_id === groupId)
      .map((s) => s.id);
  const workspaceOf = (id: string) =>
    get().services.find((s) => s.id === id)?.workspace_id ??
    get().runtime[id]?.workspaceId ??
    useWorkspaceStore.getState().activeWorkspaceId;
  /** Applied at once, saved behind it: a fold has to feel instant, and the worst a failed write
   *  costs is a group that comes back open next launch — not worth a toast. */
  const writeCollapsed = (workspaceId: string, keys: string[]) => {
    set((s) => ({ collapsedByWorkspace: { ...s.collapsedByWorkspace, [workspaceId]: keys } }));
    void setSetting(collapsedKey(workspaceId), JSON.stringify(keys)).catch(() => {});
  };

  return {
    services: [],
    groups: [],
    runtime: {},
    loading: false,
    collapsedByWorkspace: {},

    load: async (workspaceId) => {
      startSync();
      set({ loading: true });
      try {
        const known = get().collapsedByWorkspace[workspaceId];
        const [services, groups, collapsed] = await Promise.all([
          api.listServices(workspaceId),
          api.listServiceGroups(workspaceId),
          known ? Promise.resolve(known) : loadCollapsed(workspaceId),
        ]);
        // A load for a workspace the user has already left must not overwrite the one they are in.
        const current = useWorkspaceStore.getState().activeWorkspaceId === workspaceId;
        // In one write with the list, so the groups never paint open for a frame and then fold.
        // Filed by workspace, so keeping it for one the user has left is harmless — but never over
        // a fold made while this was reading, which is newer than the row it read.
        set((s) => ({
          ...(current ? { services, groups } : {}),
          ...(s.collapsedByWorkspace[workspaceId]
            ? {}
            : { collapsedByWorkspace: { ...s.collapsedByWorkspace, [workspaceId]: collapsed } }),
        }));
      } catch (err) {
        pushErrorToast(String(err));
      } finally {
        set({ loading: false });
      }
    },

    toggleCollapsed: (workspaceId, key) => {
      const folded = get().collapsedByWorkspace[workspaceId] ?? [];
      writeCollapsed(workspaceId, folded.includes(key) ? folded.filter((k) => k !== key) : [...folded, key]);
    },

    add: async (service) => {
      try {
        const created = await api.createService(service);
        set((s) => ({ services: [...s.services, created] }));
        return created;
      } catch (err) {
        pushErrorToast(String(err));
        return null;
      }
    },

    save: async (service) => {
      try {
        // Written first: the backend is what refuses a dependency loop, and showing the new graph
        // before it answered would leave the list claiming an arrangement that was rejected.
        await api.updateService(service);
        set((s) => ({ services: s.services.map((row) => (row.id === service.id ? service : row)) }));
        return true;
      } catch (err) {
        pushErrorToast(String(err));
        return false;
      }
    },

    remove: async (id) => {
      try {
        // The backend stops it first and waits: deleting the definition of something still running
        // would leave a process nothing on screen can name, let alone stop.
        await api.deleteService(id);
      } catch (err) {
        pushErrorToast(String(err));
        return;
      }
      set((s) => {
        const { [id]: _gone, ...runtime } = s.runtime;
        return { runtime };
      });
      // Re-read rather than filtered locally: deleting a service also rewrites every `depends_on`
      // that named it (see `delete_service`), and those rows are stale here now.
      const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
      if (workspaceId) await get().load(workspaceId);
    },

    addGroup: async (workspaceId, name) => {
      try {
        const group = await api.createServiceGroup(workspaceId, name);
        set((s) => ({ groups: [...s.groups, group] }));
        return group;
      } catch (err) {
        pushErrorToast(String(err));
        return null;
      }
    },

    renameGroup: async (id, name) => {
      try {
        await api.renameServiceGroup(id, name);
        set((s) => ({ groups: s.groups.map((g) => (g.id === id ? { ...g, name } : g)) }));
      } catch (err) {
        pushErrorToast(String(err));
      }
    },

    removeGroup: async (id) => {
      const owner = get().groups.find((g) => g.id === id)?.workspace_id;
      try {
        await api.deleteServiceGroup(id);
      } catch (err) {
        pushErrorToast(String(err));
        return;
      }
      // A fold remembered for a group that is gone would sit in its settings row forever.
      const folded = owner ? get().collapsedByWorkspace[owner] : undefined;
      if (owner && folded?.includes(id)) writeCollapsed(owner, folded.filter((k) => k !== id));
      // Its services survive, ungrouped — so the list has to be re-read rather than filtered.
      const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
      if (workspaceId) await get().load(workspaceId);
    },

    start: (id) => {
      const workspaceId = workspaceOf(id);
      if (!workspaceId) return Promise.resolve();
      return attempt(api.startServices(workspaceId, [id], false));
    },

    debug: (id) => {
      const workspaceId = workspaceOf(id);
      if (!workspaceId) return Promise.resolve();
      return attempt(api.startServices(workspaceId, [id], true));
    },

    stop: (id) => attempt(api.stopServices([id])),

    restart: (id) => {
      const workspaceId = workspaceOf(id);
      if (!workspaceId) return Promise.resolve();
      return attempt(api.restartServices(workspaceId, [id]));
    },

    startGroup: (groupId) => {
      const members = membersOf(groupId);
      // A one-shot that already finished is not re-run by starting its group — the migration ran,
      // and running it again is something to ask for by name. Unless it is all the group has left.
      const pending = members.filter((id) => get().runtime[id]?.status !== "completed");
      const ids = pending.length ? pending : members;
      const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
      if (!ids.length || !workspaceId) return Promise.resolve();
      // The collection mocks marked «Arrancar con los servicios» come up with the group (user,
      // 2026-10-23: «para arrancarlo junto con el resto del proyecto»). Best effort: a mock that
      // cannot bind says so, and the services start regardless.
      // One notification for all of them, not a toast per mock: a collection of ten mocks on a port
      // that is taken would otherwise be ten toasts at once.
      void mockStartWithServices(workspaceId)
        .then((errors) => {
          if (!errors.length) return;
          notify({
            source: "services",
            workspaceId,
            titleKey: "notifications.gaps.mocksFailed",
            params: { count: errors.length },
            detail: errors.slice(0, 3).join(" · ") + (errors.length > 3 ? " …" : ""),
            status: "error",
            target: { view: "api" },
            key: `mocksStart:${workspaceId}`,
          });
        })
        .catch(() => {});
      return attempt(api.startServices(workspaceId, ids));
    },

    stopGroup: (groupId) => {
      const ids = membersOf(groupId);
      if (!ids.length) return Promise.resolve();
      return attempt(api.stopServices(ids));
    },

    restartGroup: (groupId) => {
      const ids = membersOf(groupId);
      const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
      if (!ids.length || !workspaceId) return Promise.resolve();
      return attempt(api.restartServices(workspaceId, ids));
    },

    runtimeOf: (id) => get().runtime[id],
  };
});

/** The statuses in which a service has a process, or is on its way to having one — what the row's
 *  primary button reads as "stop" rather than "start". */
export function isActive(runtime: ServiceRuntime | undefined): boolean {
  if (!runtime) return false;
  return (
    runtime.alive ||
    runtime.status === "waiting" ||
    runtime.status === "restarting" ||
    runtime.status === "stopping"
  );
}

/** One service that is up, wherever it belongs. */
export interface RunningService {
  id: string;
  name: string;
  workspaceId: string;
  status: ServiceStatus;
  /** Not in the workspace on screen — the row it belongs to is not in the list below it. */
  foreign: boolean;
}

/**
 * Everything with a live process right now, across every workspace.
 *
 * Built from `runtime` rather than from `services`, and that is the whole point: `services` holds
 * one workspace and a process does not stop when you look at another one.
 *
 * **A pure function over the map, not a `getState()` selector**, so its callers subscribe to exactly
 * what the answer depends on and re-render when it changes.
 */
export function deriveRunning(
  runtime: Record<string, ServiceRuntime>,
  activeWorkspaceId: string | null,
): RunningService[] {
  const out: RunningService[] = [];
  for (const entry of Object.values(runtime)) {
    if (!entry.alive) continue;
    out.push({
      id: entry.id,
      name: entry.name,
      workspaceId: entry.workspaceId,
      status: entry.status,
      foreign: entry.workspaceId !== activeWorkspaceId,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** How a status is coloured, in one place so the tree, the console header and the status bar agree. */
export const STATUS_TONE: Record<ServiceStatus, string> = {
  stopped: "var(--cf-text-muted)",
  waiting: "var(--cf-text-muted)",
  starting: "var(--cf-warning)",
  ready: "var(--cf-success)",
  completed: "var(--cf-success)",
  failed: "var(--cf-danger)",
  stopping: "var(--cf-warning)",
  restarting: "var(--cf-warning)",
};
