import { create } from "zustand";
import {
  ASSISTANT_MIN,
  BAR_WIDTH,
  fitShell,
  PROJECTS_FOLDED,
  PROJECTS_MIN,
  RAIL_WIDTH,
} from "../lib/panelFit";
import { useLayoutStore } from "./layoutStore";
import { usePanesStore } from "./panesStore";
import { useUiStore } from "./uiStore";

/**
 * What the shell gives up when the *window* is narrow: the projects panel is drawn as its chips and
 * the assistant opens over the work, before the app on screen is squeezed. Never written to the
 * user's layout — when the window grows, everything is where it was left.
 *
 * Main window only: an island has neither of the two.
 */

/** The work's own room, whichever app is showing: the shell must not refold as the app changes. */
const CENTER = 480;
/** The narrowest work column with the terminal beside the app instead of under it. */
const SIDE_DOCK_FROM = 1400;
/** Under this height the terminal takes a third of the window at most. */
const SHORT_WINDOW = 820;

interface ShellFitState {
  /** The width the shell is laid out in: the window's, or the most the user lets it use. */
  width: number;
  height: number;
  /** The projects panel folds although the user has it open. */
  foldProjects: boolean;
  /** Folded for lack of room, and opened over the work. */
  projectsOver: boolean;
  /** The most the projects panel may be drawn at. */
  projectsMax: number;
  /** The assistant opens over the work: there is no room beside it. */
  floatAssistant: boolean;
  assistantMax: number;
  /** The assistant was put away because the window shrank, and comes back when it grows. */
  assistantWaiting: boolean;
  /** The work column's width — what the terminal's place depends on. */
  column: number;
  setColumn: (width: number) => void;
  setProjectsOver: (over: boolean) => void;
}

export const useShellFitStore = create<ShellFitState>((set) => ({
  width: 0,
  height: 0,
  foldProjects: false,
  projectsOver: false,
  projectsMax: Infinity,
  floatAssistant: false,
  assistantMax: Infinity,
  assistantWaiting: false,
  column: 0,
  setColumn: (column) => set({ column }),
  setProjectsOver: (projectsOver) => set({ projectsOver }),
}));

function measure(resized: boolean): void {
  const layout = useLayoutStore.getState();
  const limit = usePanesStore.getState().maxWidth;
  const width = limit > 0 ? Math.min(limit, window.innerWidth) : window.innerWidth;
  const projects = !layout.flags.sidebarCollapsed;
  let assistant = useUiStore.getState().aiPanelOpen;
  const before = useShellFitStore.getState();

  const float = fitShell(width, CENTER, { projects, assistant: true }, layout.keepFirst).floatAssistant;
  let waiting = before.assistantWaiting;
  if (resized && assistant && float && !before.floatAssistant) {
    waiting = true;
    assistant = false;
  } else if (resized && !assistant && waiting && !float) {
    waiting = false;
    assistant = true;
  }

  const beside = assistant && !float;
  const { foldProjects } = fitShell(width, CENTER, { projects, assistant: beside }, layout.keepFirst);
  const room = width - RAIL_WIDTH - CENTER - BAR_WIDTH;
  const projectsMax = Math.max(PROJECTS_MIN, room - (beside ? ASSISTANT_MIN : 0));
  const drawn = !projects || foldProjects ? PROJECTS_FOLDED : Math.min(layout.sizes.sidebarWidth, projectsMax);
  const assistantMax = Math.max(ASSISTANT_MIN, float ? width - RAIL_WIDTH - PROJECTS_FOLDED - 40 : room - drawn);

  useShellFitStore.setState({
    width,
    height: window.innerHeight,
    foldProjects,
    projectsOver: before.projectsOver && foldProjects,
    projectsMax,
    floatAssistant: float,
    assistantMax,
    assistantWaiting: waiting,
  });
  if (assistant !== useUiStore.getState().aiPanelOpen) useUiStore.setState({ aiPanelOpen: assistant });
}

/** Follows the window and what is open in it. Returns its way out. */
export function startShellFit(): () => void {
  measure(false);
  const onResize = () => measure(true);
  window.addEventListener("resize", onResize);
  const stops = [
    useLayoutStore.subscribe((now, before) => {
      if (now.flags !== before.flags || now.keepFirst !== before.keepFirst || now.sizes.sidebarWidth !== before.sizes.sidebarWidth) measure(false);
    }),
    useUiStore.subscribe((now, before) => {
      if (now.aiPanelOpen === before.aiPanelOpen) return;
      // Opened or shut by the user: there is nothing left to bring back.
      if (now.aiPanelOpen) useShellFitStore.setState({ assistantWaiting: false });
      measure(false);
    }),
    usePanesStore.subscribe((now, before) => {
      if (now.maxWidth !== before.maxWidth) measure(true);
    }),
  ];
  return () => {
    window.removeEventListener("resize", onResize);
    stops.forEach((stop) => stop());
  };
}

/** Whether the projects panel is drawn as its chips, by the user's hand or for lack of room. */
export function projectsFolded(): boolean {
  const { foldProjects, projectsOver } = useShellFitStore.getState();
  return useLayoutStore.getState().flags.sidebarCollapsed || (foldProjects && !projectsOver);
}

export function useProjectsFolded(): boolean {
  const flag = useLayoutStore((s) => s.flags.sidebarCollapsed);
  const forced = useShellFitStore((s) => s.foldProjects && !s.projectsOver);
  return flag || forced;
}

/** The fold button, its shortcut and Codi. Where the panel does not fit it opens over the work. */
export function toggleProjects(): void {
  const layout = useLayoutStore.getState();
  if (projectsFolded()) {
    if (layout.flags.sidebarCollapsed) layout.toggleFlag("sidebarCollapsed");
    if (useShellFitStore.getState().foldProjects) useShellFitStore.setState({ projectsOver: true });
    return;
  }
  if (useShellFitStore.getState().projectsOver) useShellFitStore.setState({ projectsOver: false });
  else layout.toggleFlag("sidebarCollapsed");
}

/** Whether the terminal stands beside the apps: asked for, and with room for it. */
export function useDockBeside(): boolean {
  const wanted = usePanesStore((s) => s.terminalSide);
  const fits = useShellFitStore((s) => s.column >= SIDE_DOCK_FROM);
  return wanted && fits;
}

/** The tallest the terminal is drawn under an app — `Infinity` where the window is tall enough. */
export function useDockMaxHeight(): number {
  return useShellFitStore((s) => (s.height > 0 && s.height < SHORT_WINDOW ? Math.max(140, Math.round(s.height * 0.3)) : Infinity));
}
