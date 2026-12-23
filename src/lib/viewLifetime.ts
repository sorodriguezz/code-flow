import type { MainView } from "../state/uiStore";

/**
 * Views that are put away after a while out of sight.
 *
 * A view that was opened stays mounted, hidden, so that coming back to it is instant and nothing
 * in progress is lost — a terminal's shell, the API client's sockets, an unsaved draft. That is
 * right for the views that hold such things and a standing cost for the ones that do not: opened
 * once in the morning, the code map's graph and the toolbox's editors stayed in memory, and in
 * every render pass of the app, until it was closed.
 *
 * The ones listed here hold nothing that exists only while they are mounted, and do nothing while
 * hidden: what they show is read again from the repository or from a store when they open (the
 * toolbox's inputs are its store's, the map is fetched, the variables are the files'). Put away,
 * they cost nothing; opened again, they are built as on their first visit. Every other view — the
 * editor, the chats, the API client, the remote and the agents among them — is never touched.
 *
 * Pipelines is deliberately not here although it holds no draft: its poll is started by the view
 * and goes on off the tab while a run is live, which is how the bell says a build finished
 * (`ciStore.watch`). Put away, it would stop saying so.
 */
export const PUT_AWAY_VIEWS: ReadonlySet<MainView> = new Set<MainView>(["toolbox", "codemap", "env"]);

/** How long out of sight before a view is put away. Long enough that going back and forth between
 *  two tabs while working never rebuilds either. */
export const PUT_AWAY_AFTER_MS = 10 * 60_000;

/**
 * The mounted views to put away now: the listed ones that are not on screen and were last seen
 * longer ago than {@link PUT_AWAY_AFTER_MS}. A view with no record of when it was last seen was
 * mounted before anything was tracked and is left alone.
 */
export function viewsToPutAway(
  mounted: ReadonlySet<MainView>,
  onScreen: readonly MainView[],
  lastSeen: ReadonlyMap<MainView, number>,
  now: number,
): MainView[] {
  return [...mounted].filter((view) => {
    if (onScreen.includes(view) || !PUT_AWAY_VIEWS.has(view)) return false;
    const seen = lastSeen.get(view);
    return seen !== undefined && now - seen >= PUT_AWAY_AFTER_MS;
  });
}
