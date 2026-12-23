import { create } from "zustand";
import { getSetting, setSetting } from "../lib/tauri/commands";
import {
  EMPTY_PANES,
  MAX_PANES,
  readPanes,
  visiblePanes,
  type PaneMode,
  type PaneShares,
  type PanesRecord,
  type SavedPanes,
} from "../lib/panes";
import { appByKey } from "../lib/railApps";
import { REPO_VIEWS, useUiStore, viewKeyOf, type ApiWorkspace, type MainView } from "./uiStore";
import { useWindowStore } from "./windowStore";
import { translate } from "./languageStore";
import { pushErrorToast } from "./toastStore";

/**
 * Which apps this window shows at once, and how they are arranged («Disposición»).
 *
 * One app is the default and stays exactly what it was. With more, `uiStore.activeView` is the app
 * being worked in — the one the shortcuts, the title row and the history are about — and this store
 * keeps it among the ones on screen: going to an app that is not there puts it where the user was
 * working, and going to one that is only moves the focus.
 *
 * What fits is decided by the area the apps are drawn in (`setArea`), so the same arrangement shows
 * four apps on a wide monitor and one in a small window on it, with the rest waiting.
 */
const SETTING = "layout_panes";

interface PanesState extends PanesRecord {
  area: { width: number; height: number };
  /** Apps on screen, in the arrangement's order. One alone when nothing else fits or is wanted. */
  shown: string[];
  /** In the arrangement, with no room now. */
  waiting: string[];
  /** Keys that cannot be shown for the open repository (Pipelines without a host, the Revisor off). */
  unavailable: string[];
  /** A guided tour is on: it points at one app at a time. */
  suspended: boolean;
  menuOpen: boolean;

  load: () => Promise<void>;
  /** Recomputes what is on screen from the arrangement and the room there is. */
  settle: () => void;
  setArea: (width: number, height: number) => void;
  setUnavailable: (keys: string[]) => void;
  setMenuOpen: (open: boolean) => void;
  setMode: (mode: PaneMode) => void;
  /** Works in an app already on screen. */
  focusPane: (key: string) => void;
  /** Moves on to the next app on screen, or the previous one. */
  step: (by: 1 | -1) => boolean;
  /** Puts `next` where `key` is; already in the arrangement, the two swap. */
  changePane: (key: string, next: string) => void;
  addPane: (key: string) => void;
  removePane: (key: string) => void;
  /** To the first place, which is the large one in the arrangements that have one. */
  makeMain: (key: string) => void;
  only: (key: string) => void;
  /** Live while a border is dragged; `commit` writes it. */
  setShares: (shares: PaneShares, commit: boolean) => void;
  apply: (arrangement: { mode: PaneMode; keys: string[]; shares?: PaneShares }) => void;
  save: (name: string) => void;
  forget: (id: string) => void;
  setMaxWidth: (width: number) => void;
  setTerminalSide: (side: boolean) => void;
}

/** A key something can be drawn for. */
export function isPaneKey(key: string): boolean {
  return REPO_VIEWS.includes(key as MainView) || appByKey(key) !== undefined;
}

export function paneTarget(key: string): { view: MainView; workspace?: ApiWorkspace } {
  const [view, workspace] = key.split(":");
  return { view: view as MainView, workspace: workspace as ApiWorkspace | undefined };
}

export function focusedPane(): string {
  const { activeView, apiWorkspace } = useUiStore.getState();
  return viewKeyOf(activeView, apiWorkspace);
}

const detached = (key: string) => useWindowStore.getState().satellites.some((s) => s.kind === "app" && s.ref_id === key);

/** What fills an arrangement that asks for more apps than were chosen. */
function fillers(): string[] {
  return [useUiStore.getState().lastRepoView, "changes", "editor", "api:requests", "notes", "graph"];
}

const PARTS: Record<PaneMode, number> = { single: 1, columns: 2, rows: 2, mainSide: 3, mainBelow: 3, grid: 4 };

export const usePanesStore = create<PanesState>((set, get) => {
  const persist = () => {
    const { mode, keys, shares, saved, maxWidth, terminalSide } = get();
    void setSetting(SETTING, JSON.stringify({ mode, keys, shares, saved, maxWidth, terminalSide })).catch((error) =>
      pushErrorToast(translate("layout.saveFailed", { error: String(error) })),
    );
  };

  /** Recomputes what is on screen, and tells `uiStore` — which is what the apps ask. */
  const settle = () => {
    const s = get();
    const usable = s.keys.filter((key) => !s.unavailable.includes(key) && !detached(key));
    const next =
      s.suspended || s.area.width <= 0
        ? { shown: [focusedPane()], waiting: [] }
        : visiblePanes(s.mode, usable, focusedPane(), s.area.width, s.area.height);
    if (!sameList(s.shown, next.shown) || !sameList(s.waiting, next.waiting)) set(next);
    const beside = next.shown.length > 1 ? next.shown : [];
    if (!sameList(useUiStore.getState().beside, beside)) useUiStore.setState({ beside });
  };

  const change = (patch: Partial<PanesRecord>) => {
    set(patch);
    settle();
    persist();
  };

  const focusPane = (key: string) => {
    if (focusedPane() === key) return;
    const { view, workspace } = paneTarget(key);
    // Straight onto the store: `setActiveView` also closes Settings, and pressing in an app is not
    // going anywhere.
    useUiStore.setState({ activeView: view, ...(workspace ? { apiWorkspace: workspace } : {}) });
  };

  return {
    ...EMPTY_PANES,
    area: { width: 0, height: 0 },
    shown: [viewKeyOf("graph", "requests")],
    waiting: [],
    unavailable: [],
    suspended: false,
    menuOpen: false,
    settle,

    load: async () => {
      const raw = await getSetting(SETTING).catch(() => null);
      set(readPanes(raw, isPaneKey));
      const { mode, keys } = get();
      // The window opens on the graph; an arrangement without it opens on its own first app, rather
      // than losing one to a screen nobody asked for.
      if (mode !== "single" && !keys.includes(focusedPane()) && focusedPane() === "graph") focusPane(keys[0]);
      settle();
    },

    setArea: (width, height) => {
      const { area } = get();
      if (area.width === width && area.height === height) return;
      set({ area: { width, height } });
      settle();
    },

    setUnavailable: (unavailable) => {
      if (sameList(get().unavailable, unavailable)) return;
      set({ unavailable });
      settle();
    },

    setMenuOpen: (menuOpen) => set({ menuOpen }),

    setMode: (mode) => {
      if (mode === "single") return change({ mode });
      const focused = focusedPane();
      const keys = get().keys.includes(focused) ? get().keys.slice() : [focused, ...get().keys].slice(0, MAX_PANES);
      for (const key of fillers()) {
        if (keys.length >= PARTS[mode]) break;
        if (!keys.includes(key) && !detached(key)) keys.push(key);
      }
      change({ mode, keys });
    },

    focusPane,

    step: (by) => {
      const { shown } = get();
      if (shown.length < 2) return false;
      const at = shown.indexOf(focusedPane());
      focusPane(shown[(at + by + shown.length) % shown.length]);
      return true;
    },

    changePane: (key, next) => {
      if (key === next) return;
      const keys = get().keys.map((entry) => (entry === key ? next : entry === next ? key : entry));
      // Focus first: with it still on the app that leaves, the change below would put it back.
      const wasThere = get().keys.includes(next);
      change({ keys });
      if (!wasThere || focusedPane() === key) focusPane(next);
    },

    addPane: (key) => {
      const { keys, mode } = get();
      if (keys.includes(key) || keys.length >= MAX_PANES) return;
      change({ keys: [...keys, key], mode: mode === "single" ? "columns" : mode });
    },

    removePane: (key) => {
      const keys = get().keys.filter((entry) => entry !== key);
      if (keys.length === 0) return;
      const wasFocused = focusedPane() === key;
      // Without its key first, so the focus moving away from it is not taken for a replacement.
      set({ keys });
      if (wasFocused) focusPane(keys[0]);
      change(keys.length < 2 ? { mode: "single", keys } : { keys });
    },

    makeMain: (key) => {
      const { keys } = get();
      if (!keys.includes(key)) return;
      change({ keys: [key, ...keys.filter((entry) => entry !== key)] });
    },

    only: (key) => {
      focusPane(key);
      change({ mode: "single" });
    },

    setShares: (shares, commit) => {
      set({ shares });
      if (commit) persist();
    },

    apply: ({ mode, keys, shares }) => {
      const known = keys.filter((key) => isPaneKey(key) && !detached(key));
      if (known.length === 0) return;
      set({ mode: known.length > 1 ? mode : "single", keys: known, ...(shares ? { shares: { ...get().shares, ...shares } } : {}) });
      if (!known.includes(focusedPane())) focusPane(known[0]);
      change({});
    },

    save: (name) => {
      const { mode, keys, shares, saved } = get();
      const clean = name.trim();
      if (!clean || mode === "single") return;
      const entry: SavedPanes = { id: crypto.randomUUID(), name: clean, mode, keys, shares };
      // Saving under a name that exists is saving over it.
      change({ saved: [...saved.filter((s) => s.name.toLowerCase() !== clean.toLowerCase()), entry] });
    },

    forget: (id) => change({ saved: get().saved.filter((s) => s.id !== id) }),
    setMaxWidth: (maxWidth) => change({ maxWidth }),
    setTerminalSide: (terminalSide) => change({ terminalSide }),
  };
});

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((entry, i) => entry === b[i]);
}

/** Going to an app that is not in the arrangement puts it where the user was working. */
useUiStore.subscribe((ui, before) => {
  const now = viewKeyOf(ui.activeView, ui.apiWorkspace);
  const was = viewKeyOf(before.activeView, before.apiWorkspace);
  if (now === was) return;
  const s = usePanesStore.getState();
  if (s.mode === "single" || s.suspended || s.keys.includes(now)) {
    s.settle();
    return;
  }
  const at = Math.max(0, s.keys.indexOf(was));
  s.apply({ mode: s.mode, keys: s.keys.map((key, i) => (i === at ? now : key)) });
});

/** An app sent to a window of its own leaves its place until it comes back. */
useWindowStore.subscribe((now, before) => {
  if (now.satellites !== before.satellites) usePanesStore.getState().settle();
});

/** One app at a time while a guided tour points at things, and the arrangement back after it. */
export function suspendPanes(suspended: boolean): void {
  if (usePanesStore.getState().suspended === suspended) return;
  usePanesStore.setState({ suspended, menuOpen: false });
  usePanesStore.getState().settle();
}
