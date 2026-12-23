import type { LayoutKey } from "../state/layoutStore";
import type { MainView } from "../state/uiStore";

/**
 * Sharing out the width of an app between its content and its side panels when there is not enough
 * for everyone — a small screen, a small window on a large one, or one of several apps side by side.
 *
 * Nothing here is ever written to the user's layout: what it answers is what to *draw*. The widths on
 * record and the panels the user folded stay as they are, so when the room comes back so does the
 * arrangement.
 */

/** What is left of a panel that folded: the bar that opens it (`CollapsedPanelBar`). */
export const BAR_WIDTH = 28;

export interface FitPanel {
  id: string;
  side: "left" | "right";
  /** The width on record. */
  want: number;
  /** The narrowest it still works at. */
  min: number;
  /** Folded by the user: it only takes its bar, and room never unfolds it. */
  shut?: boolean;
  /** Kept beside the content by the user: the last to fold, the lowest number the very last. */
  pinned?: number;
}

export interface FitResult {
  /** Drawn width of each panel that is beside the content. */
  widths: Record<string, number>;
  /** Folded for lack of room — not the ones the user shut. */
  folded: string[];
}

/**
 * First every panel gives width, down to its minimum; then they fold one at a time — the right-hand
 * ones first, from the outside in, then the lists on the left — until the content has `center`.
 * A panel that turns out to fit after a bigger one folded comes back.
 */
export function fitPanels(width: number, center: number, panels: readonly FitPanel[]): FitResult {
  const open = panels.filter((panel) => !panel.shut);
  const rights = open.filter((panel) => panel.side === "right").reverse();
  const lefts = open.filter((panel) => panel.side === "left").reverse();
  const order = [...rights, ...lefts];
  const queue = [
    ...order.filter((panel) => panel.pinned === undefined),
    ...order.filter((panel) => panel.pinned !== undefined).sort((a, b) => (b.pinned ?? 0) - (a.pinned ?? 0)),
  ];

  const folded = new Set<string>();
  const shutBars = (panels.length - open.length) * BAR_WIDTH;
  const needed = () =>
    shutBars + open.reduce((sum, panel) => sum + (folded.has(panel.id) ? BAR_WIDTH : panel.min), 0);

  const gone: FitPanel[] = [];
  for (const panel of queue) {
    if (width - needed() >= center) break;
    folded.add(panel.id);
    gone.unshift(panel);
  }
  for (const panel of gone) {
    folded.delete(panel.id);
    if (width - needed() < center) folded.add(panel.id);
  }

  const live = open.filter((panel) => !folded.has(panel.id));
  const room = width - center - needed();
  const gap = live.reduce((sum, panel) => sum + Math.max(0, panel.want - panel.min), 0);
  const share = gap > 0 ? Math.max(0, Math.min(1, room / gap)) : 0;
  const widths: Record<string, number> = {};
  for (const panel of live) {
    widths[panel.id] = Math.floor(panel.min + Math.max(0, panel.want - panel.min) * share);
  }
  return { widths, folded: [...folded] };
}

/** The narrowest each side panel still works at, and the edge it stands on. */
export const PANEL_FIT: Partial<Record<LayoutKey, { min: number; side: "left" | "right" }>> = {
  graphDiffWidth: { min: 280, side: "right" },
  changesListWidth: { min: 220, side: "left" },
  editorTreeWidth: { min: 200, side: "left" },
  editorChangesWidth: { min: 240, side: "right" },
  apiSidebarWidth: { min: 220, side: "left" },
  apiSnippetWidth: { min: 300, side: "right" },
  dbSidebarWidth: { min: 220, side: "left" },
  dbAiWidth: { min: 280, side: "right" },
  storiesListWidth: { min: 240, side: "left" },
  remoteSidebarWidth: { min: 200, side: "left" },
  remoteDetailsWidth: { min: 280, side: "right" },
  notesSidebarWidth: { min: 200, side: "left" },
  notesOutlineWidth: { min: 160, side: "right" },
  diagramsSidebarWidth: { min: 200, side: "left" },
  flowsSidebarWidth: { min: 200, side: "left" },
  architectureSidebarWidth: { min: 180, side: "left" },
  vaultSidebarWidth: { min: 220, side: "left" },
  chatSidebarWidth: { min: 200, side: "left" },
  pipelinesListWidth: { min: 220, side: "left" },
  toolboxListWidth: { min: 200, side: "left" },
  containersListWidth: { min: 200, side: "left" },
  kubeTopologySideWidth: { min: 200, side: "right" },
};

/** The width each app's content is never squeezed under while a panel can still give way. */
export const CENTER_MIN: Record<MainView, number> = {
  graph: 500,
  changes: 460,
  editor: 480,
  pipelines: 460,
  reviewer: 460,
  codemap: 460,
  env: 460,
  api: 480,
  agents: 480,
  stories: 460,
  remote: 480,
  notes: 440,
  diagrams: 460,
  flows: 480,
  architecture: 460,
  design: 460,
  toolbox: 440,
  containers: 440,
  vault: 420,
  chat: 460,
};

/** The app rail and the hairlines of the shell's row. */
export const RAIL_WIDTH = 50;
/** The projects panel folded to its chips. */
export const PROJECTS_FOLDED = 56;
export const PROJECTS_MIN = 232;
export const ASSISTANT_MIN = 420;
/** The narrowest an app's own list is counted at when deciding what the shell gives up. */
const LIST_MIN = 220;

export type KeepFirst = "list" | "assistant";

export interface ShellFit {
  /** The projects panel is drawn as its chips although the user has it open. */
  foldProjects: boolean;
  /** The assistant opens over the work instead of beside it. */
  floatAssistant: boolean;
}

/**
 * What the shell gives up in a narrow window, before the app on screen loses its own list. `keep`
 * is the user's answer to which of the two matters more: the app's list, or the assistant beside it.
 */
export function fitShell(
  width: number,
  center: number,
  open: { projects: boolean; assistant: boolean },
  keep: KeepFirst,
): ShellFit {
  const room = width - RAIL_WIDTH - center;
  const list = keep === "list" ? LIST_MIN : BAR_WIDTH;
  const projects = open.projects ? PROJECTS_MIN : PROJECTS_FOLDED;
  if (keep === "list") {
    const floatAssistant = open.assistant && room - list - projects < ASSISTANT_MIN;
    // The assistant yields first, but only when that is what makes the projects fit.
    const foldedHelps = open.assistant && room - list - PROJECTS_FOLDED >= ASSISTANT_MIN;
    if (floatAssistant && foldedHelps) return { foldProjects: open.projects, floatAssistant: false };
    const left = room - list - (open.assistant && !floatAssistant ? ASSISTANT_MIN : 0);
    return { foldProjects: open.projects && left < PROJECTS_MIN, floatAssistant };
  }
  const assistant = open.assistant ? ASSISTANT_MIN : 0;
  const foldProjects = open.projects && room - list - assistant < PROJECTS_MIN;
  return {
    foldProjects,
    floatAssistant: open.assistant && room - list - PROJECTS_FOLDED < ASSISTANT_MIN,
  };
}
