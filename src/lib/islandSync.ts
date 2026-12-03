import { getCurrentWindow } from "@tauri-apps/api/window";
import { listenWindowMessages, onWindowMessage, sendTo } from "./windowBus";
import { MAIN_LABEL, WINDOW } from "./windowIdentity";

/**
 * What the main window does with its own copy of an app while that app lives in an island.
 *
 * Every webview has its own zustand stores, so detaching Notes leaves the main window holding the
 * tree it had loaded at that moment. Nothing told it about what the island wrote afterwards — the
 * workspace-scoped stores only re-read on a workspace switch — so the island coming back showed the
 * old tree, and detaching again (a fresh webview, a fresh read) showed the new one. Worse, the stale
 * copy could still *write*: the API client and the database persist their open tabs from memory, and
 * a workspace switch in the main window flushed the old tabs over the island's.
 *
 * So the main window lets go of the app while it is out and reads it again when it comes back:
 *
 * - **before it leaves** (`flushBeforeIsland`): what this window still owes the database is written,
 *   so the island boots onto it;
 * - **when it has left** (`islandOpened`): the copy is dropped — nothing stale on screen, nothing
 *   stale written back, and the store's workspace subscription goes quiet the way it does for a
 *   store that was never loaded;
 * - **when it is back** (`islandReturned`): read again from the database, which holds everything
 *   the island did.
 *
 * Stores register themselves at module scope; one that was never imported here has nothing to drop.
 * Main window only — an island never holds another island's app.
 *
 * # What never reaches the database travels by hand
 *
 * The database is the handover for what is written down, and nothing else. A response the API
 * client got back, a query's grid in the database client: in memory only, on purpose (a 50 MB
 * body is not a row), so detaching the app showed the request without the answer it had just had
 * (user report, 2026-12-02: «abro el api client y hago una petición… y al sacarlo en modo isla
 * pierdo la respuesta»). A store that has such state gives it a `handoff`:
 *
 * - **on the way out**, the main window takes the snapshot just before it lets go of its copy and
 *   keeps it; the island, once its store is loaded, asks for it (`app-claim`) and adopts it;
 * - **on the way back**, the island's close waits while it sends its own snapshots home
 *   (`app-return`), and the main window adopts them once it has read the app again.
 *
 * Every hop is best-effort with a short wait: a snapshot that does not arrive leaves exactly what
 * there was before this existed — the app as the database has it.
 */
export interface IslandApp {
  /** Writes what this window still holds and the database does not. */
  flush?: () => Promise<void>;
  /** Drops this window's copy. Only called when `isLoaded()`. */
  release?: () => void;
  /** Whether this window has loaded the app at all. */
  isLoaded: () => boolean;
  /** Reads it again from the database. */
  reload: () => Promise<void>;
  /** What this store holds only in memory, handed to the window that takes the app over. */
  handoff?: IslandHandoff;
}

export interface IslandHandoff {
  /** Unique across stores: one island can hold several (the API client and its runtime). */
  key: string;
  /** What to hand over right now, or `null` when there is nothing worth sending. Plain data. */
  snapshot: () => unknown;
  /** Takes a snapshot from the other window. Waits for its own store to be loaded if it must, and
   *  drops what no longer fits (another workspace, a tab that is gone). */
  adopt: (data: unknown) => Promise<void> | void;
}

/** How long an island waits for the main window's answer, and a closing one for its receipt. */
const CLAIM_TIMEOUT_MS = 2500;
const RETURN_TIMEOUT_MS = 1500;

const apps = new Map<string, IslandApp[]>();
/** Apps this window let go of, so they come back loaded even though `isLoaded()` now says no. */
const released = new Set<IslandApp>();

/** Registers a store under the rail ids (`appKey`) whose island holds it. */
export function registerIslandApp(refIds: string[], app: IslandApp): void {
  for (const refId of refIds) apps.set(refId, [...(apps.get(refId) ?? []), app]);
  if (!app.handoff) return;
  if (WINDOW.main) {
    listenAsMain();
    // Given back by an island while this store was not even imported here: adopted now.
    for (const refId of refIds) {
      const back = returned.get(refId);
      if (back && app.handoff.key in back) {
        const data = back[app.handoff.key];
        delete back[app.handoff.key];
        void Promise.resolve(app.handoff.adopt(data)).catch(() => {});
      }
    }
    return;
  }
  const own = WINDOW.satellite;
  if (own?.kind === "app" && refIds.includes(own.refId)) void claimFromMain(own.refId, app.handoff);
}

// ===================== handing over what is only in memory =====================

/** Snapshots taken as an app left for an island, until the island claims them. Main window. */
const stashed = new Map<string, Record<string, unknown>>();
/** Snapshots an island sent back as it closed, until the app is read again here. Main window. */
const returned = new Map<string, Record<string, unknown>>();

function snapshotsOf(refId: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const app of apps.get(refId) ?? []) {
    if (!app.handoff || !app.isLoaded()) continue;
    try {
      const data = app.handoff.snapshot();
      if (data != null) out[app.handoff.key] = data;
    } catch {
      // A snapshot that cannot be taken is one that is not handed over — never a failed detach.
    }
  }
  return out;
}

let mainListening = false;
function listenAsMain(): void {
  if (mainListening) return;
  mainListening = true;
  onWindowMessage((message, from) => {
    if (message.kind === "app-claim") {
      // Taken when the app left; or now, if the island asked before this window let go of it.
      const data = stashed.get(message.refId) ?? snapshotsOf(message.refId);
      stashed.delete(message.refId);
      void sendTo(from, {
        kind: "app-handoff",
        requestId: message.requestId,
        data: Object.keys(data).length > 0 ? data : null,
      }).catch(() => {});
    } else if (message.kind === "app-return") {
      returned.set(message.refId, message.data);
      void sendTo(from, { kind: "app-returned", requestId: message.requestId }).catch(() => {});
    }
  });
}

/** The island's half of the way out: asks once, adopts what comes, and arms the way back. */
const claimed = new Set<string>();
async function claimFromMain(refId: string, handoff: IslandHandoff): Promise<void> {
  armReturn(refId);
  if (claimed.has(handoff.key)) return;
  claimed.add(handoff.key);
  const requestId = crypto.randomUUID();
  let answer: (data: Record<string, unknown> | null) => void = () => {};
  const answered = new Promise<Record<string, unknown> | null>((resolve) => (answer = resolve));
  let stop: (() => void) | null = null;
  try {
    // Listening before asking: an answer that beats the listener would be lost.
    stop = await listenWindowMessages((message) => {
      if (message.kind === "app-handoff" && message.requestId === requestId) answer(message.data);
    });
    await sendTo(MAIN_LABEL, { kind: "app-claim", requestId, refId });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const data = await Promise.race([
      answered,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), CLAIM_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
    if (data && handoff.key in data) await handoff.adopt(data[handoff.key]);
  } catch {
    // No answer: the island shows what the database has, as it did before.
  } finally {
    stop?.();
  }
}

/**
 * The island's half of the way back. Listening to the close request is what makes Tauri hold the
 * close until the handler resolves — every way out (the return button, the red one, the tray's
 * «put the desk away») is one. Bounded by `RETURN_TIMEOUT_MS`: a main window that does not answer
 * costs the snapshot, never the close.
 */
let returnArmed = false;
function armReturn(refId: string): void {
  if (returnArmed) return;
  returnArmed = true;
  void getCurrentWindow()
    .onCloseRequested(async () => {
      const data = snapshotsOf(refId);
      if (Object.keys(data).length === 0) return;
      const requestId = crypto.randomUUID();
      let stop: (() => void) | null = null;
      try {
        let answer: () => void = () => {};
        const answered = new Promise<void>((resolve) => (answer = resolve));
        stop = await listenWindowMessages((message) => {
          if (message.kind === "app-returned" && message.requestId === requestId) answer();
        });
        await sendTo(MAIN_LABEL, { kind: "app-return", requestId, refId, data });
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([answered, new Promise<void>((resolve) => (timer = setTimeout(resolve, RETURN_TIMEOUT_MS)))]);
        clearTimeout(timer);
      } catch {
        // Gone without it: the main window reads the app from the database, as before.
      } finally {
        stop?.();
      }
    })
    .catch(() => {});
}

export async function flushBeforeIsland(refId: string): Promise<void> {
  if (!WINDOW.main) return;
  await Promise.all((apps.get(refId) ?? []).map((app) => (app.isLoaded() ? app.flush?.().catch(() => {}) : undefined)));
}

export function islandOpened(refId: string): void {
  if (!WINDOW.main) return;
  for (const app of apps.get(refId) ?? []) {
    if (!app.release || !app.isLoaded()) continue;
    // Flushed again rather than trusted: a tray restore reopens islands without passing the rail.
    void (app.flush?.() ?? Promise.resolve())
      .catch(() => {})
      .then(() => {
        // The last moment this window has it: what only lives in memory is kept for the island.
        if (app.handoff && app.isLoaded()) {
          try {
            const data = app.handoff.snapshot();
            if (data != null) stashed.set(refId, { ...stashed.get(refId), [app.handoff.key]: data });
          } catch {
            // Not handed over; the island shows what the database has.
          }
        }
        app.release?.();
        released.add(app);
      });
  }
}

export function islandReturned(refId: string): void {
  if (!WINDOW.main) return;
  // A snapshot the island never claimed is stale now: the island's own came back instead, or none.
  stashed.delete(refId);
  const back = returned.get(refId);
  for (const app of apps.get(refId) ?? []) {
    const wasReleased = released.delete(app);
    const reloaded = wasReleased || app.isLoaded() ? app.reload().catch(() => {}) : Promise.resolve();
    const key = app.handoff?.key;
    if (!back || !key || !(key in back)) continue;
    const data = back[key];
    delete back[key];
    // After the reload: the tabs it adopts into are the ones the island left in the database.
    void reloaded.then(() => app.handoff?.adopt(data)).catch(() => {});
  }
  // What no store here has registered for waits for it (`registerIslandApp`).
  if (back && Object.keys(back).length === 0) returned.delete(refId);
}

/** Tests only. */
export function resetIslandSyncForTests(): void {
  apps.clear();
  released.clear();
  stashed.clear();
  returned.clear();
}
