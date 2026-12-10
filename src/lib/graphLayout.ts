import type { CommitInfo } from "../types/domain";

export interface GraphRow {
  commit: CommitInfo;
  row: number;
  lane: number;
}

export interface GraphEdge {
  fromRow: number;
  fromLane: number;
  toRow: number;
  toLane: number;
}

export interface GraphLayout {
  rows: GraphRow[];
  edges: GraphEdge[];
  laneCount: number;
}

/**
 * The lane palette.
 *
 * **Lane 0 follows the accent.** It is the first-parent line of the commit you are standing on
 * (`pinned` in `computeGraphLayout`: HEAD, or the working tree's row on top of it), so the line you
 * are on wears the app's own colour — the colour the sidebar gives the checked-out branch — and
 * changes with it when the accent does. It used to be whatever sat on top of the history, which on
 * "all branches" is whichever branch moved last: another branch wore the accent and read as the one
 * checked out (user's report, 2026-12-10). A CSS variable rather than a hex, which the SVG
 * strokes resolve at paint time. (The ref chips no longer wear their lane: they are coloured by kind
 * — see `REF_HUE` in `GraphView`.)
 *
 * **The rest avoid red and green.** Everywhere else in this app those two already mean state — an
 * added line, a deleted file, a failed job — and a lane that happened to come out green read as
 * "this branch is fine", one that came out red as "this one is broken". What is left is the
 * mid-lightness band that reads on both themes: teal, amber, pink, sky, violet.
 */
export const LANE_COLORS = [
  "var(--cf-accent)",
  "#14b8a6", // teal
  "#f59e0b", // amber
  "#ec4899", // pink
  "#38bdf8", // sky
  "#a78bfa", // violet
];

/**
 * Assigns each commit a lane so the graph can be drawn like `git log --graph --all`.
 * Expects commits pre-ordered topologically + chronologically (children before parents),
 * which is what the backend's `list_commits` returns.
 *
 * `side` names rows that hang off the history without being part of it — the stashes. They take a
 * free lane for their own row and hold none for their parent, so the line into the commit they
 * were made on is a short branch and never a lane that runs on below it.
 *
 * `pinned` is the row lane 0 is kept for: nothing above it takes that lane, so it and its
 * first-parent line run down lane 0 — the accent — wherever it sits in the history. Ignored when it
 * is not among `commits` (a filtered history), so a lane is never held for a row that never comes.
 */
export function computeGraphLayout(
  commits: CommitInfo[],
  side: ReadonlySet<string> = new Set(),
  pinned: string | null = null,
): GraphLayout {
  const indexById = new Map<string, number>();
  commits.forEach((c, i) => indexById.set(c.id, i));

  const activeLanes: (string | null)[] = pinned && indexById.has(pinned) ? [pinned] : [];
  const rows: GraphRow[] = new Array(commits.length);

  const findFreeLane = (): number => {
    const free = activeLanes.findIndex((slot) => slot === null);
    if (free !== -1) return free;
    activeLanes.push(null);
    return activeLanes.length - 1;
  };

  commits.forEach((commit, row) => {
    let lane = activeLanes.findIndex((slot) => slot === commit.id);
    if (lane === -1) {
      lane = findFreeLane();
    }
    activeLanes[lane] = null;
    // Two lines that meet here end here. A branch that forked off a commit holds a slot waiting for
    // it as well as the line it lies on; the extra slot, left behind, was a lane kept open down the
    // rest of the history for a commit already drawn.
    activeLanes.forEach((slot, i) => {
      if (slot === commit.id) activeLanes[i] = null;
    });

    if (side.has(commit.id)) {
      rows[row] = { commit, row, lane };
      return;
    }
    commit.parent_ids.forEach((parentId, parentIdx) => {
      if (parentIdx === 0) {
        activeLanes[lane] = parentId;
        return;
      }
      const alreadyTracked = activeLanes.some((slot) => slot === parentId);
      if (!alreadyTracked) {
        const mergeLane = findFreeLane();
        activeLanes[mergeLane] = parentId;
      }
    });

    rows[row] = { commit, row, lane };
  });

  const edges: GraphEdge[] = [];
  rows.forEach(({ commit, row, lane }) => {
    commit.parent_ids.forEach((parentId) => {
      const parentRow = indexById.get(parentId);
      if (parentRow === undefined) return; // parent outside the loaded window
      edges.push({
        fromRow: row,
        fromLane: lane,
        toRow: parentRow,
        toLane: rows[parentRow].lane,
      });
    });
  });

  const laneCount = rows.reduce((max, r) => Math.max(max, r.lane + 1), 1);

  return { rows, edges, laneCount };
}

export function laneColor(lane: number): string {
  return LANE_COLORS[lane % LANE_COLORS.length];
}
