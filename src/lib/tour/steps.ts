import {
  Bot,
  ClipboardList,
  Database,
  KeyRound,
  MessagesSquare,
  MonitorSmartphone,
  Network,
  NotebookPen,
  Route,
  Send,
  Waypoints,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type { TranslationKey } from "../i18n/translations";
import type { Chord } from "../keys";
import type { ApiWorkspace, MainView } from "../../state/uiStore";
import type { TourStage } from "./stage";

/** Where the card goes relative to whatever the step is pointing at. */
export type TourPlacement =
  /** Beside the anchor, on whichever side has room. The default, and right for anything small. */
  | "auto"
  /** In the middle of the window, with no spotlight. For the steps that aren't about a control. */
  | "center"
  /** *Inside* the anchor, near its bottom edge. For anchors big enough to be the point themselves —
   * a whole view, the settings dialog — where dimming everything but the anchor is the highlight
   * and the card just needs somewhere out of the way to sit. */
  | "inside";

export interface TourStep {
  id: string;
  /** Which chapter the progress chip names. Steps are grouped so a tour reads as a few parts. */
  chapterKey: TranslationKey;
  titleKey: TranslationKey;
  bodyKey: TranslationKey;
  /**
   * CSS selectors for the thing to spotlight, **in order of preference** — the first one on screen
   * wins.
   *
   * A list rather than one selector because several of these controls only exist under conditions
   * the tour can't manufacture: the request builder appears once a request is open, the roster rail
   * once the workspace has an agent, and a user taking a tour on an empty workspace has nothing for
   * them to point at. The fallback is the view that holds them, which always exists, so the step
   * still lands somewhere real instead of degrading to a floating card.
   */
  anchors?: string[];
  placement?: TourPlacement;
  /**
   * A key combination the body names, substituted into it as `{key}`.
   *
   * Never spelled out in the copy, because the copy is one string and the two platforms write the
   * same chord differently — a sentence that says "⌘I, or Ctrl+I on Windows" makes every reader
   * work out which half is theirs, and half of it is always wrong for them. `chordLabel` renders
   * the local notation and nothing else.
   */
  chord?: Chord;
  /** Extra breathing room around the anchor, in px. Defaults to 8. */
  padding?: number;
  /** Corner radius of the spotlight. Defaults to 10. */
  radius?: number;
  stage?: TourStage;
}

/**
 * Which tour is being walked.
 *
 * **There is one tour for the main window and one per workspace app, rather than a single tour over
 * everything.** The single one covered all of it and was, by the only measure that counts, too
 * long: people skipped it, and skipping is all-or-nothing — the reader who bailed at step 20 also
 * lost the four settings steps they had not reached yet. Splitting it puts the length in the
 * reader's hands. The main tour is what the app opens with and is scoped to the window it opens on;
 * everything inside an app is behind that app's own launcher, taken when and if that app is the one
 * you are about to use.
 */
export type TourId =
  | "main"
  | "api"
  | "db"
  | "agents"
  | "stories"
  | "remote"
  | "notes"
  | "diagrams"
  | "vault"
  /** The chat workspace. Until it had one, the launcher on the chat screen fell back to the main
   *  tour — whose first stage is the repository graph, so asking for help about chat took you away
   *  from it. */
  | "chat"
  /** The CI screen — the one whose central idea (a run has a shape, not a list) most needs saying
   *  out loud. */
  | "pipelines"
  /** Flujos, the automations app — a canvas whose rules (what may connect to what) are worth a
   *  sentence before the first drag. */
  | "flows"
  /** Arquitectura — a canvas too, and lenses over it, whose panel opens on a click and not on a
   *  drag; the one Codi could only describe in a sentence until it had a tour (2026-10-22). */
  | "architecture"
  /** Codi, the voice assistant — not an app on the rail but a window of its own, so its tour stages
   *  its settings and says the rest: how to talk to it, what it does, what it never does. */
  | "codi";

/**
 * The one-screen tour of the main window.
 *
 * The order goes **outside in**: what a workspace is, then the repositories in it, then the views
 * onto one repository, then the panels around the work, then the apps on the rail as a set, and only
 * at the end the settings — because settings is where you go once you know what you are
 * configuring, and a tour that opens with a preferences dialog has taught nothing yet.
 *
 * What is deliberately *not* here: anything that lives inside one of the apps on the rail. Those are
 * named together in one step, which says each has a tour of its own.
 */
const MAIN_TOUR: TourStep[] = [
  {
    id: "welcome",
    chapterKey: "tour.chapter.start",
    titleKey: "tour.welcome.title",
    bodyKey: "tour.welcome.body",
    placement: "center",
  },
  {
    id: "workspaces",
    chapterKey: "tour.chapter.start",
    titleKey: "tour.workspaces.title",
    bodyKey: "tour.workspaces.body",
    anchors: ['[data-tour="workspace-switcher"]'],
  },
  {
    id: "addRepo",
    chapterKey: "tour.chapter.repos",
    titleKey: "tour.addRepo.title",
    bodyKey: "tour.addRepo.body",
    anchors: ['[data-tour="projects-actions"]'],
    padding: 6,
  },
  {
    id: "projects",
    chapterKey: "tour.chapter.repos",
    titleKey: "tour.projects.title",
    bodyKey: "tour.projects.body",
    anchors: ['[data-tour="projects-panel"]'],
  },
  // One card for the three tabs rather than one card each: the tabs are a set, and what a reader
  // needs at this point is which of the three to click, not a tour of any of them.
  {
    id: "repoTabs",
    chapterKey: "tour.chapter.workspace",
    titleKey: "tour.repoTabs.title",
    bodyKey: "tour.repoTabs.body",
    anchors: ['[data-tour="repo-tabs"]'],
  },
  // The editor is the one of the three that is a workbench rather than a screen, so it keeps a card
  // of its own — folded down from four to one, since the two things nobody finds unaided (the
  // rail's panels and the inline AI edit, which has no button at all) fit in a paragraph.
  {
    id: "editor",
    chapterKey: "tour.chapter.workspace",
    titleKey: "tour.editor.title",
    bodyKey: "tour.editor.body",
    chord: "Mod+I",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: { view: "editor" },
  },
  // The Revisor right after the editor, on its first screen: it is where the work done in the
  // three tabs above is read back — where the commit the repository stands on is — and where the
  // checks that are missing are run (3.0).
  {
    id: "commitStatus",
    chapterKey: "tour.chapter.workspace",
    titleKey: "tour.commitStatus.title",
    bodyKey: "tour.commitStatus.body",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: { view: "reviewer" },
  },
  // The panel is opened behind the spotlight, but the spotlight stays on the button that opens it:
  // "what is in here" is answered by the card, and "how do I get it back" only by pointing.
  {
    id: "aiPanel",
    chapterKey: "tour.chapter.ai",
    titleKey: "tour.aiPanel.title",
    bodyKey: "tour.aiPanel.body",
    anchors: ['[data-tour="toggle-ai-panel"]', '[data-tour="ai-panel"]'],
    padding: 6,
    stage: { ai: true },
  },
  // On the assistant's "+" rather than in the projects panel: the glasses that used to open a pull
  // request from its link gave their place to the project initializer (2026-09-26), and "From a
  // link…" in this menu, plus the chord the body names, are the ways in that stayed. Staged with the
  // panel open, like the step before it, so the button exists to be pointed at.
  {
    id: "prReview",
    chapterKey: "tour.chapter.ai",
    titleKey: "tour.prReview.title",
    bodyKey: "tour.prReview.body",
    chord: "Mod+Shift+L",
    anchors: ['[data-tour="ai-new"]', '[data-tour="ai-panel"]'],
    padding: 6,
    stage: { ai: true },
  },
  {
    id: "terminal",
    chapterKey: "tour.chapter.tools",
    titleKey: "tour.terminal.title",
    bodyKey: "tour.terminal.body",
    anchors: ['[data-tour="toggle-terminal"]', '[data-tour="toggle-services"]', '[data-tour="terminal-dock"]'],
    padding: 6,
    stage: { terminal: true },
  },
  // Also the handover, which is why it is staged on an app rather than left on the graph: with one
  // of them open, the rail shows what "the app on screen" means — the lit icon is the one the
  // graduation cap at the rail's foot would explain. The ring takes the apps only; the cap gets its
  // own step at the very end.
  {
    id: "workspaceApps",
    chapterKey: "tour.chapter.tools",
    titleKey: "tour.workspaceApps.title",
    bodyKey: "tour.workspaceApps.body",
    anchors: ['[data-tour="workspace-tools"]'],
    padding: 6,
    stage: { view: "api", apiWorkspace: "requests" },
  },
  // Hilo has no screen of its own — it is a panel on every thing — so the card stands alone, over
  // Notas, where «Relacionado» is the easiest one to find afterwards.
  {
    id: "thread",
    chapterKey: "tour.chapter.tools",
    titleKey: "tour.thread.title",
    bodyKey: "tour.thread.body",
    placement: "center",
    stage: { view: "notes" },
  },
  // First of the settings steps: arranging the rail for the work somebody does is the one choice
  // worth making on day one, and it is undone by picking another profile.
  {
    id: "profiles",
    chapterKey: "tour.chapter.settings",
    titleKey: "tour.profiles.title",
    bodyKey: "tour.profiles.body",
    anchors: ['[data-tour="work-profiles"]', '[data-tour="settings-panel"]'],
    placement: "inside",
    radius: 16,
    stage: { settings: "appearance", settingsTab: "rail" },
  },
  // Still in Apariencia, on how the app *looks* rather than what it shows: the scheme, its syntax
  // apart from it, and the faces — the three choices added in 3.0.4 (2026-12-07).
  {
    id: "appearance",
    chapterKey: "tour.chapter.settings",
    titleKey: "tour.appearance.title",
    bodyKey: "tour.appearance.body",
    anchors: ['[data-tour="settings-panel"]'],
    placement: "inside",
    radius: 16,
    stage: { settings: "appearance", settingsTab: "themes" },
  },
  {
    id: "settingsAi",
    chapterKey: "tour.chapter.settings",
    titleKey: "tour.settingsAi.title",
    bodyKey: "tour.settingsAi.body",
    anchors: ['[data-tour="settings-panel"]'],
    placement: "inside",
    radius: 16,
    stage: { settings: "claude" },
  },
  // Right after the engines: the other half of "what does the AI sound like" — and the newest thing
  // in the window (2026-10-09), so it lands on the reading aloud rather than on the devices.
  {
    id: "settingsVoice",
    chapterKey: "tour.chapter.settings",
    titleKey: "tour.settingsVoice.title",
    bodyKey: "tour.settingsVoice.body",
    anchors: ['[data-tour="settings-panel"]'],
    placement: "inside",
    radius: 16,
    stage: { settings: "voice", settingsTab: "reading" },
  },
  {
    id: "settingsIntegrations",
    chapterKey: "tour.chapter.settings",
    titleKey: "tour.settingsIntegrations.title",
    bodyKey: "tour.settingsIntegrations.body",
    anchors: ['[data-tour="settings-panel"]'],
    placement: "inside",
    radius: 16,
    stage: { settings: "azure" },
  },
  {
    id: "settingsProjects",
    chapterKey: "tour.chapter.settings",
    titleKey: "tour.settingsProjects.title",
    bodyKey: "tour.settingsProjects.body",
    anchors: ['[data-tour="settings-panel"]'],
    placement: "inside",
    radius: 16,
    stage: { settings: "projects" },
  },
  {
    id: "backup",
    chapterKey: "tour.chapter.settings",
    titleKey: "tour.backup.title",
    bodyKey: "tour.backup.body",
    anchors: ['[data-tour="settings-panel"]'],
    placement: "inside",
    radius: 16,
    stage: { settings: "backup" },
  },
  // Ends on the button that reopens it, rather than on a card in the middle of nothing. The last
  // thing a tour should leave behind is where to find it again — said while pointing at it, which
  // is the one place the sentence is impossible to misread.
  {
    id: "finish",
    chapterKey: "tour.chapter.done",
    titleKey: "tour.finish.title",
    bodyKey: "tour.finish.body",
    anchors: ['[data-tour="tour-launcher"]'],
    padding: 6,
  },
];

/**
 * Every app tour ends the same way: on its own launcher, having just said where the app is
 * configured.
 *
 * Both halves are the point. A reader who has just been walked through the API client is one click
 * from wanting it again, and the button that does that is a graduation cap they have seen exactly
 * once. And "where is this configured" is the question an app tour exists to answer — the settings
 * for most of them are two levels into a dialog that is not on screen while you use them.
 */
function closingStep(
  id: TourId,
  chapterKey: TranslationKey,
  // Spelled out rather than built from `id`: a template literal would need a cast to
  // `TranslationKey`, and the cast is precisely what would stop the compiler noticing a body key
  // that was never added to the dictionary.
  titleKey: TranslationKey,
  bodyKey: TranslationKey,
  stage: TourStage,
): TourStep {
  return {
    id: `${id}.done`,
    chapterKey,
    titleKey,
    bodyKey,
    // The same launcher the main tour finishes on — there is one now, at the foot of the app rail,
    // and it is always rendered. The `workspace-menu` fallback that used to sit behind this went
    // with the condition that could hide the button.
    anchors: ['[data-tour="tour-launcher"]'],
    padding: 6,
    stage,
  };
}

/** The API client's own stage: this app, on the requests side of the tab it shares with databases. */
const API_STAGE: TourStage = { view: "api", apiWorkspace: "requests" };

const API_TOUR: TourStep[] = [
  {
    id: "api.intro",
    chapterKey: "tour.chapter.api",
    titleKey: "tour.api.intro.title",
    bodyKey: "tour.api.intro.body",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: API_STAGE,
  },
  {
    id: "api.sidebar",
    chapterKey: "tour.chapter.api",
    titleKey: "tour.api.sidebar.title",
    bodyKey: "tour.api.sidebar.body",
    anchors: ['[data-tour="api-sidebar"]', '[data-tour="main-content"]'],
    stage: API_STAGE,
  },
  {
    id: "api.actions",
    chapterKey: "tour.chapter.api",
    titleKey: "tour.api.actions.title",
    bodyKey: "tour.api.actions.body",
    anchors: ['[data-tour="api-sidebar-actions"]', '[data-tour="api-sidebar"]'],
    padding: 6,
    stage: API_STAGE,
  },
  {
    id: "api.builder",
    chapterKey: "tour.chapter.api",
    titleKey: "tour.api.builder.title",
    bodyKey: "tour.api.builder.body",
    // Only exists once a request is open; the view is the fallback for an empty workspace.
    anchors: ['[data-tour="api-builder"]', '[data-tour="main-content"]'],
    placement: "inside",
    stage: API_STAGE,
  },
  {
    id: "api.protocols",
    chapterKey: "tour.chapter.api",
    titleKey: "tour.api.protocols.title",
    bodyKey: "tour.api.protocols.body",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: API_STAGE,
  },
  {
    id: "api.response",
    chapterKey: "tour.chapter.api",
    titleKey: "tour.api.response.title",
    bodyKey: "tour.api.response.body",
    anchors: ['[data-tour="api-response"]', '[data-tour="main-content"]'],
    placement: "inside",
    stage: API_STAGE,
  },
  {
    id: "api.env",
    chapterKey: "tour.chapter.api",
    titleKey: "tour.api.env.title",
    bodyKey: "tour.api.env.body",
    anchors: ['[data-tour="api-env"]', '[data-tour="api-sidebar"]'],
    stage: API_STAGE,
  },
  {
    id: "api.snippet",
    chapterKey: "tour.chapter.api",
    titleKey: "tour.api.snippet.title",
    bodyKey: "tour.api.snippet.body",
    // The panel starts closed; the switch that opens it is what the step's words point at when it is.
    anchors: ['[data-tour="api-snippet"]', '[data-tour="api-snippet-toggle"]', '[data-tour="main-content"]'],
    padding: 6,
    stage: API_STAGE,
  },
  {
    id: "api.settings",
    chapterKey: "tour.chapter.settings",
    titleKey: "tour.api.settings.title",
    bodyKey: "tour.api.settings.body",
    anchors: ['[data-tour="settings-panel"]'],
    placement: "inside",
    radius: 16,
    stage: { ...API_STAGE, settings: "api", apiSettingsTab: "network" },
  },
  {
    id: "api.collab",
    chapterKey: "tour.chapter.settings",
    titleKey: "tour.api.collab.title",
    bodyKey: "tour.api.collab.body",
    anchors: ['[data-tour="settings-panel"]'],
    placement: "inside",
    radius: 16,
    stage: { ...API_STAGE, settings: "api", apiSettingsTab: "collab" },
  },
  closingStep("api", "tour.chapter.api", "tour.api.done.title", "tour.api.done.body", API_STAGE),
];

/** The database client's stage: the other side of the same tab. */
const DB_STAGE: TourStage = { view: "api", apiWorkspace: "database" };

const DB_TOUR: TourStep[] = [
  {
    id: "db.intro",
    chapterKey: "tour.chapter.db",
    titleKey: "tour.db.intro.title",
    bodyKey: "tour.db.intro.body",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: DB_STAGE,
  },
  {
    id: "db.connect",
    chapterKey: "tour.chapter.db",
    titleKey: "tour.db.connect.title",
    bodyKey: "tour.db.connect.body",
    anchors: ['[data-tour="db-explorer-actions"]', '[data-tour="db-explorer"]'],
    padding: 6,
    stage: DB_STAGE,
  },
  // The dialog itself, not just the button that opens it. Everything a connection *is* — engine,
  // host, credentials, the SSH tunnel, the read-only guard — exists only in here, and it is the one
  // screen of that app a reader cannot stumble into from the tree.
  {
    id: "db.sources",
    chapterKey: "tour.chapter.db",
    titleKey: "tour.db.sources.title",
    bodyKey: "tour.db.sources.body",
    anchors: ['[data-tour="db-data-sources"]', '[data-tour="main-content"]'],
    placement: "inside",
    radius: 12,
    stage: { ...DB_STAGE, dbDataSources: true },
  },
  {
    id: "db.explorer",
    chapterKey: "tour.chapter.db",
    titleKey: "tour.db.explorer.title",
    bodyKey: "tour.db.explorer.body",
    anchors: ['[data-tour="db-explorer"]', '[data-tour="main-content"]'],
    stage: DB_STAGE,
  },
  {
    id: "db.console",
    chapterKey: "tour.chapter.db",
    titleKey: "tour.db.console.title",
    bodyKey: "tour.db.console.body",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: DB_STAGE,
  },
  // Straight after the console, because it is a control *in* the console and the step before it
  // has just said what a console is for. Anchored on the button rather than on the panel it opens:
  // the panel only exists once it is asked for, and a tour cannot type the question.
  {
    id: "db.ai",
    chapterKey: "tour.chapter.db",
    titleKey: "tour.db.ai.title",
    bodyKey: "tour.db.ai.body",
    anchors: ['[data-tour="db-ai"]', '[data-tour="main-content"]'],
    chord: "Mod+Alt+I",
    padding: 6,
    stage: DB_STAGE,
  },
  {
    id: "db.grid",
    chapterKey: "tour.chapter.db",
    titleKey: "tour.db.grid.title",
    bodyKey: "tour.db.grid.body",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: DB_STAGE,
  },
  {
    id: "db.tools",
    chapterKey: "tour.chapter.db",
    titleKey: "tour.db.tools.title",
    bodyKey: "tour.db.tools.body",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: DB_STAGE,
  },
  closingStep("db", "tour.chapter.db", "tour.db.done.title", "tour.db.done.body", DB_STAGE),
];

// The tour walks the Agents view's spaces in the order work moves through them.
const AGENTS_STAGE: TourStage = { view: "agents", crewSpace: "tablero" };

const AGENTS_TOUR: TourStep[] = [
  {
    id: "agents.intro",
    chapterKey: "tour.chapter.agents",
    titleKey: "tour.agents.intro.title",
    bodyKey: "tour.agents.intro.body",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: AGENTS_STAGE,
  },
  {
    id: "agents.tree",
    chapterKey: "tour.chapter.agents",
    titleKey: "tour.agents.tree.title",
    bodyKey: "tour.agents.tree.body",
    anchors: ['[data-tour="agents-tree"]', '[data-tour="main-content"]'],
    stage: AGENTS_STAGE,
  },
  {
    id: "agents.actions",
    chapterKey: "tour.chapter.agents",
    titleKey: "tour.agents.actions.title",
    bodyKey: "tour.agents.actions.body",
    anchors: ['[data-tour="agents-tree-actions"]', '[data-tour="agents-tree"]'],
    padding: 6,
    stage: AGENTS_STAGE,
  },
  {
    id: "agents.task",
    chapterKey: "tour.chapter.agents",
    titleKey: "tour.agents.task.title",
    bodyKey: "tour.agents.task.body",
    anchors: ['[data-tour="agents-tree"]', '[data-tour="main-content"]'],
    stage: { ...AGENTS_STAGE, crewSpace: "equipos" },
  },
  {
    id: "agents.chains",
    chapterKey: "tour.chapter.agents",
    titleKey: "tour.agents.chains.title",
    bodyKey: "tour.agents.chains.body",
    anchors: ['[data-tour="agents-tree"]', '[data-tour="main-content"]'],
    stage: { ...AGENTS_STAGE, crewSpace: "en-vivo" },
  },
  // The workshop: worktrees, the terminal bench (easy to mistake for the repository's terminal
  // dock, which is why it gets a step) and every piece of work started here.
  {
    id: "agents.bench",
    chapterKey: "tour.chapter.agents",
    titleKey: "tour.agents.bench.title",
    bodyKey: "tour.agents.bench.body",
    anchors: ['[data-tour="agents-tree"]', '[data-tour="main-content"]'],
    stage: { ...AGENTS_STAGE, crewSpace: "taller" },
  },
  // The dock is on every space; the roster behind it is where an agent *is defined*.
  {
    id: "agents.roster",
    chapterKey: "tour.chapter.agents",
    titleKey: "tour.agents.roster.title",
    bodyKey: "tour.agents.roster.body",
    anchors: ['[data-tour="agents-roster"]', '[data-tour="main-content"]'],
    stage: { ...AGENTS_STAGE, crewSpace: "agentes" },
  },
  {
    id: "agents.settings",
    chapterKey: "tour.chapter.settings",
    titleKey: "tour.agents.settings.title",
    bodyKey: "tour.agents.settings.body",
    anchors: ['[data-tour="settings-panel"]'],
    placement: "inside",
    radius: 16,
    stage: { ...AGENTS_STAGE, settings: "claude" },
  },
  closingStep(
    "agents",
    "tour.chapter.agents",
    "tour.agents.done.title",
    "tour.agents.done.body",
    AGENTS_STAGE,
  ),
];

const STORIES_STAGE: TourStage = { view: "stories", storiesMode: "batches" };

const STORIES_TOUR: TourStep[] = [
  {
    id: "stories.intro",
    chapterKey: "tour.chapter.stories",
    titleKey: "tour.stories.intro.title",
    bodyKey: "tour.stories.intro.body",
    anchors: ['[data-tour="stories-modes"]', '[data-tour="main-content"]'],
    stage: STORIES_STAGE,
  },
  {
    id: "stories.write",
    chapterKey: "tour.chapter.stories",
    titleKey: "tour.stories.write.title",
    bodyKey: "tour.stories.write.body",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: STORIES_STAGE,
  },
  {
    id: "stories.list",
    chapterKey: "tour.chapter.stories",
    titleKey: "tour.stories.list.title",
    bodyKey: "tour.stories.list.body",
    anchors: ['[data-tour="stories-list"]', '[data-tour="main-content"]'],
    stage: STORIES_STAGE,
  },
  {
    id: "stories.publish",
    chapterKey: "tour.chapter.stories",
    titleKey: "tour.stories.publish.title",
    bodyKey: "tour.stories.publish.body",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: STORIES_STAGE,
  },
  {
    id: "stories.review",
    chapterKey: "tour.chapter.stories",
    titleKey: "tour.stories.review.title",
    bodyKey: "tour.stories.review.body",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: { view: "stories", storiesMode: "review" },
  },
  {
    id: "stories.wiki",
    chapterKey: "tour.chapter.stories",
    titleKey: "tour.stories.wiki.title",
    bodyKey: "tour.stories.wiki.body",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: { view: "stories", storiesMode: "wiki" },
  },
  {
    id: "stories.settings",
    chapterKey: "tour.chapter.settings",
    titleKey: "tour.stories.settings.title",
    bodyKey: "tour.stories.settings.body",
    anchors: ['[data-tour="settings-panel"]'],
    placement: "inside",
    radius: 16,
    stage: { ...STORIES_STAGE, settings: "azure" },
  },
  closingStep(
    "stories",
    "tour.chapter.stories",
    "tour.stories.done.title",
    "tour.stories.done.body",
    STORIES_STAGE,
  ),
];

const REMOTE_STAGE: TourStage = { view: "remote" };

const REMOTE_TOUR: TourStep[] = [
  {
    id: "remote.intro",
    chapterKey: "tour.chapter.remote",
    titleKey: "tour.remote.intro.title",
    bodyKey: "tour.remote.intro.body",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: REMOTE_STAGE,
  },
  {
    id: "remote.hosts",
    chapterKey: "tour.chapter.remote",
    titleKey: "tour.remote.hosts.title",
    bodyKey: "tour.remote.hosts.body",
    anchors: ['[data-tour="remote-hosts"]', '[data-tour="main-content"]'],
    stage: REMOTE_STAGE,
  },
  {
    id: "remote.connect",
    chapterKey: "tour.chapter.remote",
    titleKey: "tour.remote.connect.title",
    bodyKey: "tour.remote.connect.body",
    anchors: ['[data-tour="remote-connect"]', '[data-tour="main-content"]'],
    padding: 6,
    stage: REMOTE_STAGE,
  },
  {
    id: "remote.session",
    chapterKey: "tour.chapter.remote",
    titleKey: "tour.remote.session.title",
    bodyKey: "tour.remote.session.body",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: REMOTE_STAGE,
  },
  {
    id: "remote.files",
    chapterKey: "tour.chapter.remote",
    titleKey: "tour.remote.files.title",
    bodyKey: "tour.remote.files.body",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: REMOTE_STAGE,
  },
  // Anchored on the host list and not on a panel of its own, because that is the point being made:
  // a bucket and a storage account are rows in the same list as an SSH machine, saved the same way
  // and belonging to the same workspace. A step that pointed at a separate panel would be teaching
  // the opposite.
  {
    id: "remote.cloud",
    chapterKey: "tour.chapter.remote",
    titleKey: "tour.remote.cloud.title",
    bodyKey: "tour.remote.cloud.body",
    anchors: ['[data-tour="remote-hosts"]', '[data-tour="main-content"]'],
    stage: REMOTE_STAGE,
  },
  {
    id: "remote.forwards",
    chapterKey: "tour.chapter.remote",
    titleKey: "tour.remote.forwards.title",
    bodyKey: "tour.remote.forwards.body",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: REMOTE_STAGE,
  },
  {
    id: "remote.screen",
    chapterKey: "tour.chapter.remote",
    titleKey: "tour.remote.screen.title",
    bodyKey: "tour.remote.screen.body",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: REMOTE_STAGE,
  },
  closingStep(
    "remote",
    "tour.chapter.remote",
    "tour.remote.done.title",
    "tour.remote.done.body",
    REMOTE_STAGE,
  ),
];

const NOTES_STAGE: TourStage = { view: "notes" };

/**
 * The Notes tour.
 *
 * Shorter than the others on purpose. A notes app has almost no concepts to explain — you type and
 * it saves — so the tour's job is what is *not* obvious from looking at it: that filing is
 * drag-and-drop and deleting a folder keeps what is in it, that the search box reads bodies and not
 * just titles, that templates exist at all, and that two of the toolbar's icons — the sparkle and
 * the reference — are how you get an engine to write a paragraph and how you link one note to
 * another, neither of which has an obvious keyboard shortcut to stumble onto.
 */
const NOTES_TOUR: TourStep[] = [
  {
    id: "notes.intro",
    chapterKey: "tour.chapter.notes",
    titleKey: "tour.notes.intro.title",
    bodyKey: "tour.notes.intro.body",
    anchors: ['[data-tour="notes-view"]', '[data-tour="main-content"]'],
    placement: "inside",
    stage: NOTES_STAGE,
  },
  {
    id: "notes.tree",
    chapterKey: "tour.chapter.notes",
    titleKey: "tour.notes.tree.title",
    bodyKey: "tour.notes.tree.body",
    anchors: ['[data-tour="notes-tree"]', '[data-tour="notes-view"]'],
    stage: NOTES_STAGE,
  },
  {
    id: "notes.search",
    chapterKey: "tour.chapter.notes",
    titleKey: "tour.notes.search.title",
    bodyKey: "tour.notes.search.body",
    anchors: ['[data-tour="notes-search"]', '[data-tour="notes-view"]'],
    padding: 6,
    stage: NOTES_STAGE,
  },
  {
    id: "notes.tags",
    chapterKey: "tour.chapter.notes",
    titleKey: "tour.notes.tags.title",
    bodyKey: "tour.notes.tags.body",
    anchors: ['[data-tour="notes-tags"]', '[data-tour="notes-view"]'],
    stage: NOTES_STAGE,
  },
  {
    id: "notes.editor",
    chapterKey: "tour.chapter.notes",
    titleKey: "tour.notes.editor.title",
    bodyKey: "tour.notes.editor.body",
    anchors: ['[data-tour="notes-view"]', '[data-tour="main-content"]'],
    placement: "inside",
    stage: NOTES_STAGE,
  },
  {
    id: "notes.ai",
    chapterKey: "tour.chapter.notes",
    titleKey: "tour.notes.ai.title",
    bodyKey: "tour.notes.ai.body",
    // Only on screen with a note open; a step taken from the gallery falls back to the view
    // itself, same as `notes.editor` above.
    anchors: ['[data-tour="notes-ai"]', '[data-tour="notes-view"]', '[data-tour="main-content"]'],
    padding: 6,
    stage: NOTES_STAGE,
  },
  {
    id: "notes.reference",
    chapterKey: "tour.chapter.notes",
    titleKey: "tour.notes.reference.title",
    bodyKey: "tour.notes.reference.body",
    anchors: ['[data-tour="notes-link"]', '[data-tour="notes-view"]', '[data-tour="main-content"]'],
    padding: 6,
    stage: NOTES_STAGE,
  },
  {
    id: "notes.templates",
    chapterKey: "tour.chapter.notes",
    titleKey: "tour.notes.templates.title",
    bodyKey: "tour.notes.templates.body",
    anchors: ['[data-tour="notes-templates"]', '[data-tour="notes-view"]'],
    padding: 6,
    stage: NOTES_STAGE,
  },
  closingStep(
    "notes",
    "tour.chapter.notes",
    "tour.notes.done.title",
    "tour.notes.done.body",
    NOTES_STAGE,
  ),
];

const DIAGRAMS_STAGE: TourStage = { view: "diagrams" };

/** The same stage with the "Draw with AI" window up. Four steps share it, and a stage is applied
 *  whole — so it is written once rather than spread inline and drifting by a field. */
const DIAGRAMS_AI_STAGE: TourStage = { ...DIAGRAMS_STAGE, diagramsAi: true };

/**
 * The Diagrams tour.
 *
 * **Weighted towards drawing with an engine, deliberately.** The rest of this app is a drawing
 * canvas, and a drawing canvas explains itself the moment you drag a box out of the palette — the
 * tour would be telling you what you can already see. What it cannot show you is that you can
 * describe an architecture in a sentence and have it drawn; that doing so *adds to* what is on the
 * canvas rather than replacing it; that there is an undo for it which is not draw.io's own; and
 * what does and does not leave the machine when you press Generate. Four of these steps are that,
 * and the four are the reason the tour exists.
 *
 * The canvas itself is draw.io in an iframe, which sets the one hard constraint on the whole tour:
 * **nothing inside that frame can be spotlighted.** The four buttons this app injects into the
 * editor's toolbar — save as template, export, the AI sparkle, version history — are in another document, where a
 * selector from here reaches nothing and a rectangle means something else. So the steps about them
 * point at what they *produce* (the AI window, which the stage opens) or at the pane that holds
 * them, and say where the button is in words.
 */
const DIAGRAMS_TOUR: TourStep[] = [
  {
    id: "diagrams.intro",
    chapterKey: "tour.chapter.diagrams",
    titleKey: "tour.diagrams.intro.title",
    bodyKey: "tour.diagrams.intro.body",
    anchors: ['[data-tour="diagrams-view"]', '[data-tour="main-content"]'],
    placement: "inside",
    stage: DIAGRAMS_STAGE,
  },
  {
    id: "diagrams.tree",
    chapterKey: "tour.chapter.diagrams",
    titleKey: "tour.diagrams.tree.title",
    bodyKey: "tour.diagrams.tree.body",
    anchors: ['[data-tour="diagrams-tree"]', '[data-tour="diagrams-view"]'],
    stage: DIAGRAMS_STAGE,
  },
  {
    id: "diagrams.new",
    chapterKey: "tour.chapter.diagrams",
    titleKey: "tour.diagrams.new.title",
    bodyKey: "tour.diagrams.new.body",
    anchors: ['[data-tour="diagrams-new"]', '[data-tour="diagrams-view"]'],
    padding: 6,
    stage: DIAGRAMS_STAGE,
  },
  {
    id: "diagrams.search",
    chapterKey: "tour.chapter.diagrams",
    titleKey: "tour.diagrams.search.title",
    bodyKey: "tour.diagrams.search.body",
    anchors: ['[data-tour="diagrams-search"]', '[data-tour="diagrams-view"]'],
    padding: 6,
    stage: DIAGRAMS_STAGE,
  },
  {
    id: "diagrams.gallery",
    chapterKey: "tour.chapter.diagrams",
    titleKey: "tour.diagrams.gallery.title",
    bodyKey: "tour.diagrams.gallery.body",
    // Only on screen with no diagram open — the gallery *is* the "nothing open" state. A tour taken
    // with one open falls back to the view, which is where the cards would be.
    anchors: ['[data-tour="diagrams-gallery"]', '[data-tour="diagrams-view"]'],
    placement: "inside",
    stage: DIAGRAMS_STAGE,
  },
  {
    id: "diagrams.canvas",
    chapterKey: "tour.chapter.diagrams",
    titleKey: "tour.diagrams.canvas.title",
    bodyKey: "tour.diagrams.canvas.body",
    anchors: ['[data-tour="diagrams-view"]', '[data-tour="main-content"]'],
    placement: "inside",
    stage: DIAGRAMS_STAGE,
  },
  {
    id: "diagrams.ai",
    chapterKey: "tour.chapter.diagramsAi",
    titleKey: "tour.diagrams.ai.title",
    bodyKey: "tour.diagrams.ai.body",
    // The window the stage just opened — but only if a diagram is open, since it lives over the
    // canvas. From the gallery this lands on the view and the copy still reads.
    anchors: ['[data-tour="diagrams-ai"]', '[data-tour="diagrams-view"]'],
    padding: 6,
    stage: DIAGRAMS_AI_STAGE,
  },
  {
    id: "diagrams.aiApply",
    chapterKey: "tour.chapter.diagramsAi",
    titleKey: "tour.diagrams.aiApply.title",
    bodyKey: "tour.diagrams.aiApply.body",
    anchors: ['[data-tour="diagrams-ai"]', '[data-tour="diagrams-view"]'],
    padding: 6,
    stage: DIAGRAMS_AI_STAGE,
  },
  {
    id: "diagrams.aiPrivacy",
    chapterKey: "tour.chapter.diagramsAi",
    titleKey: "tour.diagrams.aiPrivacy.title",
    bodyKey: "tour.diagrams.aiPrivacy.body",
    anchors: ['[data-tour="diagrams-ai"]', '[data-tour="diagrams-view"]'],
    padding: 6,
    stage: DIAGRAMS_AI_STAGE,
  },
  {
    id: "diagrams.aiUndo",
    chapterKey: "tour.chapter.diagramsAi",
    titleKey: "tour.diagrams.aiUndo.title",
    bodyKey: "tour.diagrams.aiUndo.body",
    // Drawn only while undoing a generation is still what "undo" would mean, so the header behind
    // it and then the view stand in when there is nothing to undo — which is most of the time.
    anchors: ['[data-tour="diagrams-undo"]', '[data-tour="diagrams-view"]'],
    padding: 6,
    stage: DIAGRAMS_STAGE,
  },
  {
    id: "diagrams.export",
    chapterKey: "tour.chapter.diagrams",
    titleKey: "tour.diagrams.export.title",
    bodyKey: "tour.diagrams.export.body",
    anchors: ['[data-tour="diagrams-view"]', '[data-tour="main-content"]'],
    placement: "inside",
    stage: DIAGRAMS_STAGE,
  },
  closingStep(
    "diagrams",
    "tour.chapter.diagrams",
    "tour.diagrams.done.title",
    "tour.diagrams.done.body",
    DIAGRAMS_STAGE,
  ),
];

/**
 * The keyring's stage — the view, and nothing else.
 *
 * **Deliberately does not touch a single thing inside the vault**, and that is the one rule this
 * tour has that the others don't: a stage is applied on every step, in both directions, and a tour
 * that could unlock a vault would be a tour that unlocks it by walking backwards past step three.
 * The steps therefore describe what is on screen rather than arranging it, and every one of them is
 * written to read whether the keyring is open or locked.
 */
const VAULT_STAGE: TourStage = { view: "vault" };

/**
 * The Llavero tour.
 *
 * Weighted towards the two things a password manager cannot show you by being looked at: **what
 * happens if you forget the master password** (nothing — it is unrecoverable, and that has to be
 * said before someone trusts the thing with their life's logins), and **that copying is safer than
 * revealing**, which is the opposite of what the eye reaches for.
 *
 * The rest of it is ordinary: the tree, the search box, the generator, 2FA, attachments, the trash.
 * They are here because a keyring that turns out to also do TOTP and hold a photo of a passport is
 * a keyring people use for those things, and nothing on screen says so until you go looking.
 */
const VAULT_TOUR: TourStep[] = [
  {
    id: "vault.intro",
    chapterKey: "tour.chapter.vault",
    titleKey: "tour.vault.intro.title",
    bodyKey: "tour.vault.intro.body",
    anchors: ['[data-tour="vault-view"]', '[data-tour="main-content"]'],
    placement: "inside",
    stage: VAULT_STAGE,
  },
  {
    id: "vault.master",
    chapterKey: "tour.chapter.vault",
    titleKey: "tour.vault.master.title",
    bodyKey: "tour.vault.master.body",
    // The lock screen when it is up, the whole view when the vault is already open. The copy is the
    // same either way: it is about the password, not about the box.
    anchors: ['[data-tour="vault-lock"]', '[data-tour="vault-view"]'],
    placement: "inside",
    stage: VAULT_STAGE,
  },
  {
    id: "vault.tree",
    chapterKey: "tour.chapter.vault",
    titleKey: "tour.vault.tree.title",
    bodyKey: "tour.vault.tree.body",
    anchors: ['[data-tour="vault-tree"]', '[data-tour="vault-view"]'],
    stage: VAULT_STAGE,
  },
  {
    id: "vault.search",
    chapterKey: "tour.chapter.vault",
    titleKey: "tour.vault.search.title",
    bodyKey: "tour.vault.search.body",
    anchors: ['[data-tour="vault-search"]', '[data-tour="vault-tree"]', '[data-tour="vault-view"]'],
    padding: 6,
    stage: VAULT_STAGE,
  },
  {
    id: "vault.new",
    chapterKey: "tour.chapter.vault",
    titleKey: "tour.vault.new.title",
    bodyKey: "tour.vault.new.body",
    anchors: ['[data-tour="vault-new"]', '[data-tour="vault-tree"]', '[data-tour="vault-view"]'],
    padding: 6,
    stage: VAULT_STAGE,
  },
  {
    id: "vault.drag",
    chapterKey: "tour.chapter.vault",
    titleKey: "tour.vault.drag.title",
    bodyKey: "tour.vault.drag.body",
    anchors: ['[data-tour="vault-tree"]', '[data-tour="vault-view"]'],
    stage: VAULT_STAGE,
  },
  {
    id: "vault.reveal",
    chapterKey: "tour.chapter.vaultEntry",
    titleKey: "tour.vault.reveal.title",
    bodyKey: "tour.vault.reveal.body",
    // Only on screen with an entry open. From the empty state this lands on the pane, which is
    // where the fields would be.
    anchors: ['[data-tour="vault-item"]', '[data-tour="vault-view"]'],
    placement: "inside",
    stage: VAULT_STAGE,
  },
  {
    id: "vault.generator",
    chapterKey: "tour.chapter.vaultEntry",
    titleKey: "tour.vault.generator.title",
    bodyKey: "tour.vault.generator.body",
    anchors: ['[data-tour="vault-item"]', '[data-tour="vault-view"]'],
    placement: "inside",
    stage: VAULT_STAGE,
  },
  {
    id: "vault.totp",
    chapterKey: "tour.chapter.vaultEntry",
    titleKey: "tour.vault.totp.title",
    bodyKey: "tour.vault.totp.body",
    anchors: ['[data-tour="vault-item"]', '[data-tour="vault-view"]'],
    placement: "inside",
    stage: VAULT_STAGE,
  },
  {
    id: "vault.attachments",
    chapterKey: "tour.chapter.vaultEntry",
    titleKey: "tour.vault.attachments.title",
    bodyKey: "tour.vault.attachments.body",
    anchors: ['[data-tour="vault-item"]', '[data-tour="vault-view"]'],
    placement: "inside",
    stage: VAULT_STAGE,
  },
  {
    id: "vault.scope",
    chapterKey: "tour.chapter.vaultEntry",
    titleKey: "tour.vault.scope.title",
    bodyKey: "tour.vault.scope.body",
    anchors: ['[data-tour="vault-tree"]', '[data-tour="vault-view"]'],
    stage: VAULT_STAGE,
  },
  {
    id: "vault.import",
    chapterKey: "tour.chapter.vaultSafety",
    titleKey: "tour.vault.import.title",
    bodyKey: "tour.vault.import.body",
    anchors: ['[data-tour="vault-import"]', '[data-tour="vault-tree"]', '[data-tour="vault-view"]'],
    padding: 6,
    stage: VAULT_STAGE,
  },
  {
    id: "vault.trash",
    chapterKey: "tour.chapter.vaultSafety",
    titleKey: "tour.vault.trash.title",
    bodyKey: "tour.vault.trash.body",
    anchors: ['[data-tour="vault-trash"]', '[data-tour="vault-tree"]', '[data-tour="vault-view"]'],
    padding: 6,
    stage: VAULT_STAGE,
  },
  {
    id: "vault.lock",
    chapterKey: "tour.chapter.vaultSafety",
    titleKey: "tour.vault.lock.title",
    bodyKey: "tour.vault.lock.body",
    anchors: ['[data-tour="vault-lock-button"]', '[data-tour="vault-view"]'],
    padding: 6,
    stage: VAULT_STAGE,
  },
  {
    id: "vault.backup",
    chapterKey: "tour.chapter.vaultSafety",
    titleKey: "tour.vault.backup.title",
    bodyKey: "tour.vault.backup.body",
    anchors: ['[data-tour="vault-view"]', '[data-tour="main-content"]'],
    placement: "inside",
    stage: VAULT_STAGE,
  },
  closingStep(
    "vault",
    "tour.chapter.vaultSafety",
    "tour.vault.done.title",
    "tour.vault.done.body",
    VAULT_STAGE,
  ),
];

/**
 * The chat workspace's stage — the view and nothing else, for the vault's reason: a stage is applied
 * in both directions and the app snapshot cannot put back which conversation was open, so the tour
 * never opens or switches one. Every step is written to read with or without a chat on screen.
 */
const CHAT_STAGE: TourStage = { view: "chat" };

/**
 * The Chat tour.
 *
 * About what the screen does not say by itself: that the list is one flat list that ignores the
 * workspace, that "new chat" creates nothing until the first message, what the composer's `/`, the
 * paperclip and a selection in an answer do, why the engine locks once a conversation has turns, and
 * — the one worth a step of its own — that a chat never reaches a repository, only a folder of its
 * own when file generation is on.
 */
const CHAT_TOUR: TourStep[] = [
  {
    id: "chat.intro",
    chapterKey: "tour.chapter.chat",
    titleKey: "tour.chat.intro.title",
    bodyKey: "tour.chat.intro.body",
    chord: "Mod+L",
    anchors: ['[data-tour="chat-view"]', '[data-tour="main-content"]'],
    placement: "inside",
    stage: CHAT_STAGE,
  },
  {
    id: "chat.sidebar",
    chapterKey: "tour.chapter.chat",
    titleKey: "tour.chat.sidebar.title",
    bodyKey: "tour.chat.sidebar.body",
    anchors: ['[data-tour="chat-sidebar"]', '[data-tour="chat-view"]'],
    stage: CHAT_STAGE,
  },
  {
    id: "chat.new",
    chapterKey: "tour.chapter.chat",
    titleKey: "tour.chat.new.title",
    bodyKey: "tour.chat.new.body",
    anchors: ['[data-tour="chat-new"]', '[data-tour="chat-sidebar"]', '[data-tour="chat-view"]'],
    padding: 6,
    stage: CHAT_STAGE,
  },
  {
    id: "chat.composer",
    chapterKey: "tour.chapter.chat",
    titleKey: "tour.chat.composer.title",
    bodyKey: "tour.chat.composer.body",
    anchors: ['[data-tour="chat-composer"]', '[data-tour="chat-view"]'],
    stage: CHAT_STAGE,
  },
  {
    id: "chat.model",
    chapterKey: "tour.chapter.chat",
    titleKey: "tour.chat.model.title",
    bodyKey: "tour.chat.model.body",
    anchors: ['[data-tour="chat-model"]', '[data-tour="chat-composer"]', '[data-tour="chat-view"]'],
    padding: 6,
    stage: CHAT_STAGE,
  },
  // The header's badge exists only with a conversation open; from the empty screen the step lands on
  // the capabilities checklist, which says the same thing from the composer's side.
  {
    id: "chat.files",
    chapterKey: "tour.chapter.chat",
    titleKey: "tour.chat.files.title",
    bodyKey: "tour.chat.files.body",
    anchors: ['[data-tour="chat-scope"]', '[data-tour="chat-capabilities"]', '[data-tour="chat-view"]'],
    padding: 6,
    stage: CHAT_STAGE,
  },
  closingStep("chat", "tour.chapter.chat", "tour.chat.done.title", "tour.chat.done.body", CHAT_STAGE),
];

const PIPELINES_STAGE: TourStage = { view: "pipelines" };

/**
 * The CI tour.
 *
 * Short on purpose — five steps — because the screen is three panes and one idea. The idea is the
 * third step: a run has a *shape* — jobs in columns with what waited on what, or bars on a clock in
 * the waterfall — which is the whole reason to look at it here instead of on the host.
 *
 * It is the only tour whose screen may not exist: the tab appears only on a repository linked to a
 * host with CI. The launcher offers it from that tab, and Settings offers it only while that tab is
 * there (`GeneralSettings`), so by the time anybody starts it the tab is real.
 */
const PIPELINES_TOUR: TourStep[] = [
  {
    id: "pipelines.intro",
    chapterKey: "tour.chapter.pipelines",
    titleKey: "tour.pipelines.intro.title",
    bodyKey: "tour.pipelines.intro.body",
    anchors: ['[data-tour="main-content"]'],
    placement: "inside",
    stage: PIPELINES_STAGE,
  },
  {
    id: "pipelines.list",
    chapterKey: "tour.chapter.pipelines",
    titleKey: "tour.pipelines.list.title",
    bodyKey: "tour.pipelines.list.body",
    anchors: ['[data-tour="pipelines-list"]', '[data-tour="main-content"]'],
    stage: PIPELINES_STAGE,
  },
  {
    id: "pipelines.graph",
    chapterKey: "tour.chapter.pipelines",
    titleKey: "tour.pipelines.graph.title",
    bodyKey: "tour.pipelines.graph.body",
    anchors: ['[data-tour="pipelines-graph"]', '[data-tour="main-content"]'],
    stage: PIPELINES_STAGE,
  },
  {
    id: "pipelines.actions",
    chapterKey: "tour.chapter.pipelines",
    titleKey: "tour.pipelines.actions.title",
    bodyKey: "tour.pipelines.actions.body",
    anchors: ['[data-tour="pipelines-actions"]', '[data-tour="main-content"]'],
    stage: PIPELINES_STAGE,
  },
  {
    id: "pipelines.log",
    chapterKey: "tour.chapter.pipelines",
    titleKey: "tour.pipelines.log.title",
    bodyKey: "tour.pipelines.log.body",
    anchors: ['[data-tour="pipelines-log"]', '[data-tour="main-content"]'],
    stage: PIPELINES_STAGE,
  },
  closingStep(
    "pipelines",
    "tour.chapter.pipelines",
    "tour.pipelines.done.title",
    "tour.pipelines.done.body",
    PIPELINES_STAGE,
  ),
];

const FLOWS_STAGE: TourStage = { view: "flows" };
/** The same stage with the node palette open — the one step about adding nodes. */
const FLOWS_PALETTE_STAGE: TourStage = { ...FLOWS_STAGE, flowsPalette: true };
const FLOWS_INSPECTOR_STAGE: TourStage = { ...FLOWS_STAGE, flowsInspector: true };
const FLOWS_EXECUTIONS_STAGE: TourStage = { ...FLOWS_STAGE, flowsExecutions: true };
const FLOWS_SCHEDULE_STAGE: TourStage = { ...FLOWS_STAGE, flowsSchedule: true };

/**
 * The Flujos tour.
 *
 * Short on purpose: the app is in alpha and draws flows before it runs them, so the tour is about
 * what is true today — the tree, the canvas's rules and the palette — and says plainly what is not
 * there yet. Every step that points into a flow falls back to the view, so a tour taken on an empty
 * workspace still lands somewhere real.
 */
const FLOWS_TOUR: TourStep[] = [
  {
    id: "flows.intro",
    chapterKey: "tour.chapter.flows",
    titleKey: "tour.flows.intro.title",
    bodyKey: "tour.flows.intro.body",
    anchors: ['[data-tour="flows-view"]', '[data-tour="main-content"]'],
    placement: "inside",
    stage: FLOWS_STAGE,
  },
  {
    id: "flows.tree",
    chapterKey: "tour.chapter.flows",
    titleKey: "tour.flows.tree.title",
    bodyKey: "tour.flows.tree.body",
    anchors: ['[data-tour="flows-tree"]', '[data-tour="flows-view"]'],
    stage: FLOWS_STAGE,
  },
  {
    id: "flows.new",
    chapterKey: "tour.chapter.flows",
    titleKey: "tour.flows.new.title",
    bodyKey: "tour.flows.new.body",
    anchors: ['[data-tour="flows-new"]', '[data-tour="flows-view"]'],
    padding: 6,
    stage: FLOWS_STAGE,
  },
  {
    id: "flows.share",
    chapterKey: "tour.chapter.flows",
    titleKey: "tour.flows.share.title",
    bodyKey: "tour.flows.share.body",
    anchors: ['[data-tour="flows-import"]', '[data-tour="flows-new"]', '[data-tour="flows-view"]'],
    padding: 6,
    stage: FLOWS_STAGE,
  },
  {
    id: "flows.team",
    chapterKey: "tour.chapter.flows",
    titleKey: "tour.flows.team.title",
    bodyKey: "tour.flows.team.body",
    anchors: ['[data-tour="flows-collab"]', '[data-tour="flows-new"]', '[data-tour="flows-view"]'],
    padding: 6,
    stage: FLOWS_STAGE,
  },
  {
    id: "flows.canvas",
    chapterKey: "tour.chapter.flows",
    titleKey: "tour.flows.canvas.title",
    bodyKey: "tour.flows.canvas.body",
    // Only with a flow open; otherwise the view, where the canvas would be.
    anchors: ['[data-tour="flows-canvas"]', '[data-tour="flows-view"]'],
    placement: "inside",
    stage: FLOWS_STAGE,
  },
  {
    id: "flows.palette",
    chapterKey: "tour.chapter.flows",
    titleKey: "tour.flows.palette.title",
    bodyKey: "tour.flows.palette.body",
    anchors: ['[data-tour="flows-palette"]', '[data-tour="flows-view"]'],
    padding: 6,
    stage: FLOWS_PALETTE_STAGE,
  },
  {
    id: "flows.edit",
    chapterKey: "tour.chapter.flows",
    titleKey: "tour.flows.edit.title",
    bodyKey: "tour.flows.edit.body",
    anchors: ['[data-tour="flows-toolbar"]', '[data-tour="flows-view"]'],
    padding: 6,
    stage: FLOWS_STAGE,
  },
  {
    id: "flows.ai",
    chapterKey: "tour.chapter.flows",
    titleKey: "tour.flows.ai.title",
    bodyKey: "tour.flows.ai.body",
    anchors: ['[data-tour="flows-ai"]', '[data-tour="flows-toolbar"]', '[data-tour="flows-view"]'],
    padding: 6,
    stage: FLOWS_STAGE,
  },
  {
    id: "flows.run",
    chapterKey: "tour.chapter.flows",
    titleKey: "tour.flows.run.title",
    bodyKey: "tour.flows.run.body",
    anchors: ['[data-tour="flows-run"]', '[data-tour="flows-toolbar"]', '[data-tour="flows-view"]'],
    padding: 6,
    stage: FLOWS_STAGE,
  },
  {
    id: "flows.inspector",
    chapterKey: "tour.chapter.flows",
    titleKey: "tour.flows.inspector.title",
    bodyKey: "tour.flows.inspector.body",
    anchors: ['[data-tour="flows-inspector"]', '[data-tour="flows-canvas"]', '[data-tour="flows-view"]'],
    placement: "inside",
    stage: FLOWS_INSPECTOR_STAGE,
  },
  {
    id: "flows.executions",
    chapterKey: "tour.chapter.flows",
    titleKey: "tour.flows.executions.title",
    bodyKey: "tour.flows.executions.body",
    anchors: ['[data-tour="flows-executions"]', '[data-tour="flows-view"]'],
    placement: "inside",
    stage: FLOWS_EXECUTIONS_STAGE,
  },
  {
    id: "flows.schedule",
    chapterKey: "tour.chapter.flows",
    titleKey: "tour.flows.schedule.title",
    bodyKey: "tour.flows.schedule.body",
    anchors: ['[data-tour="flows-schedule"]', '[data-tour="flows-schedule-button"]', '[data-tour="flows-view"]'],
    placement: "inside",
    stage: FLOWS_SCHEDULE_STAGE,
  },
  closingStep("flows", "tour.chapter.flows", "tour.flows.done.title", "tour.flows.done.body", FLOWS_STAGE),
];

const ARCH_STAGE: TourStage = { view: "architecture" };
/** The inspector: the Diagram lens with its panel open. */
const ARCH_PANEL_STAGE: TourStage = { ...ARCH_STAGE, archPanel: true };
const ARCH_REVIEW_STAGE: TourStage = { ...ARCH_STAGE, archLens: "review", archPanel: true };
const ARCH_DECISIONS_STAGE: TourStage = { ...ARCH_STAGE, archLens: "decisions", archPanel: true };

/**
 * The Arquitectura tour: the list, the two ways a document starts, the library and the canvas, the
 * inspector (and the rule that a click opens it while a drag does not), the sources everything else
 * reads, the lenses, and Decisiones. Every step pointing into a document falls back to the explorer
 * and then the view, so a workspace with no architecture yet still gets the whole story.
 */
const ARCHITECTURE_TOUR: TourStep[] = [
  {
    id: "architecture.intro",
    chapterKey: "tour.chapter.architecture",
    titleKey: "tour.architecture.intro.title",
    bodyKey: "tour.architecture.intro.body",
    anchors: ['[data-tour="arch-view"]', '[data-tour="main-content"]'],
    placement: "inside",
    stage: ARCH_STAGE,
  },
  {
    id: "architecture.explorer",
    chapterKey: "tour.chapter.architecture",
    titleKey: "tour.architecture.explorer.title",
    bodyKey: "tour.architecture.explorer.body",
    anchors: ['[data-tour="arch-explorer"]', '[data-tour="arch-view"]'],
    stage: ARCH_STAGE,
  },
  {
    id: "architecture.new",
    chapterKey: "tour.chapter.architecture",
    titleKey: "tour.architecture.new.title",
    bodyKey: "tour.architecture.new.body",
    anchors: ['[data-tour="arch-new"]', '[data-tour="arch-explorer"]', '[data-tour="arch-view"]'],
    padding: 6,
    stage: ARCH_STAGE,
  },
  {
    id: "architecture.library",
    chapterKey: "tour.chapter.architecture",
    titleKey: "tour.architecture.library.title",
    bodyKey: "tour.architecture.library.body",
    // Only with a document open; otherwise the view, where the editor would be.
    anchors: ['[data-tour="arch-library"]', '[data-tour="arch-view"]'],
    stage: ARCH_STAGE,
  },
  {
    id: "architecture.canvas",
    chapterKey: "tour.chapter.architecture",
    titleKey: "tour.architecture.canvas.title",
    bodyKey: "tour.architecture.canvas.body",
    anchors: ['[data-tour="arch-canvas"]', '[data-tour="arch-view"]'],
    placement: "inside",
    stage: ARCH_STAGE,
  },
  {
    id: "architecture.inspector",
    chapterKey: "tour.chapter.architecture",
    titleKey: "tour.architecture.inspector.title",
    bodyKey: "tour.architecture.inspector.body",
    anchors: ['[data-tour="arch-panel"]', '[data-tour="arch-panel-toggle"]', '[data-tour="arch-view"]'],
    stage: ARCH_PANEL_STAGE,
  },
  {
    id: "architecture.sources",
    chapterKey: "tour.chapter.architecture",
    titleKey: "tour.architecture.sources.title",
    bodyKey: "tour.architecture.sources.body",
    anchors: ['[data-tour="arch-sources-button"]', '[data-tour="arch-new"]', '[data-tour="arch-view"]'],
    padding: 6,
    stage: ARCH_STAGE,
  },
  {
    id: "architecture.lenses",
    chapterKey: "tour.chapter.architecture",
    titleKey: "tour.architecture.lenses.title",
    bodyKey: "tour.architecture.lenses.body",
    anchors: ['[data-tour="arch-lenses"]', '[data-tour="arch-view"]'],
    padding: 4,
    stage: ARCH_REVIEW_STAGE,
  },
  {
    id: "architecture.decisions",
    chapterKey: "tour.chapter.architecture",
    titleKey: "tour.architecture.decisions.title",
    bodyKey: "tour.architecture.decisions.body",
    anchors: ['[data-tour="arch-panel"]', '[data-tour="arch-lenses"]', '[data-tour="arch-view"]'],
    stage: ARCH_DECISIONS_STAGE,
  },
  closingStep("architecture", "tour.chapter.architecture", "tour.architecture.done.title", "tour.architecture.done.body", ARCH_STAGE),
];

/** Codi's settings pane — where it listens and what thinks for it. */
/** Codi's own settings section (IA › Codi): each step opens the pane it is about. */
const CODI_PANE: TourStage = { settings: "codi", settingsTab: "listen" };
const CODI_BRAIN_PANE: TourStage = { settings: "codi", settingsTab: "brain" };
const CODI_PRIVACY_PANE: TourStage = { settings: "codi", settingsTab: "privacy" };

/**
 * Codi, the voice assistant (user, 2026-10-22: «un tour de Codi»). It has no view to stage — its own
 * window is outside this one — so the steps that are about a control open its settings pane, and the
 * rest are said in the middle: how to open it and talk to it, the three kinds of thing it does
 * (orders, questions answered without moving the screen, tours), and what it never does.
 */
const CODI_TOUR: TourStep[] = [
  { id: "codi.intro", chapterKey: "tour.chapter.codi", titleKey: "tour.codi.intro.title", bodyKey: "tour.codi.intro.body", placement: "center" },
  { id: "codi.open", chapterKey: "tour.chapter.codi", titleKey: "tour.codi.open.title", bodyKey: "tour.codi.open.body", placement: "center", chord: "Mod+Alt+V" },
  {
    id: "codi.listen",
    chapterKey: "tour.chapter.codi",
    titleKey: "tour.codi.listen.title",
    bodyKey: "tour.codi.listen.body",
    anchors: ['[data-tour="settings-panel"]'],
    placement: "inside",
    radius: 16,
    stage: CODI_PANE,
  },
  {
    id: "codi.brain",
    chapterKey: "tour.chapter.codi",
    titleKey: "tour.codi.brain.title",
    bodyKey: "tour.codi.brain.body",
    anchors: ['[data-tour="settings-panel"]'],
    placement: "inside",
    radius: 16,
    stage: CODI_BRAIN_PANE,
  },
  { id: "codi.orders", chapterKey: "tour.chapter.codi", titleKey: "tour.codi.orders.title", bodyKey: "tour.codi.orders.body", placement: "center" },
  { id: "codi.questions", chapterKey: "tour.chapter.codi", titleKey: "tour.codi.questions.title", bodyKey: "tour.codi.questions.body", placement: "center" },
  {
    id: "codi.research",
    chapterKey: "tour.chapter.codi",
    titleKey: "tour.codi.research.title",
    bodyKey: "tour.codi.research.body",
    anchors: ['[data-tour="settings-panel"]'],
    placement: "inside",
    radius: 16,
    stage: { settings: "tasks", settingsTab: "other" },
  },
  { id: "codi.tours", chapterKey: "tour.chapter.codi", titleKey: "tour.codi.tours.title", bodyKey: "tour.codi.tours.body", placement: "center" },
  {
    id: "codi.memory",
    chapterKey: "tour.chapter.codi",
    titleKey: "tour.codi.memory.title",
    bodyKey: "tour.codi.memory.body",
    anchors: ['[data-tour="settings-panel"]'],
    placement: "inside",
    radius: 16,
    stage: CODI_PRIVACY_PANE,
  },
  { id: "codi.safety", chapterKey: "tour.chapter.codi", titleKey: "tour.codi.safety.title", bodyKey: "tour.codi.safety.body", placement: "center" },
];

export const TOURS: Record<TourId, TourStep[]> = {
  main: MAIN_TOUR,
  api: API_TOUR,
  db: DB_TOUR,
  agents: AGENTS_TOUR,
  stories: STORIES_TOUR,
  remote: REMOTE_TOUR,
  notes: NOTES_TOUR,
  diagrams: DIAGRAMS_TOUR,
  vault: VAULT_TOUR,
  chat: CHAT_TOUR,
  pipelines: PIPELINES_TOUR,
  flows: FLOWS_TOUR,
  architecture: ARCHITECTURE_TOUR,
  codi: CODI_TOUR,
};

/**
 * Which app tour belongs to the screen you are looking at.
 *
 * The launcher is one button that changes what it starts, rather than a button bolted into each
 * app's header. Those headers are different shapes — the API client has no header row at all — and a
 * control that moves and resizes depending on which app is open is a control nobody learns the
 * position of. At the foot of the app rail, under the icons that open the apps, it is always in the
 * same place and always about the app the rail shows as open.
 */
export interface AppTour {
  tour: TourId;
  view: MainView;
  /** For the tab that holds two apps; `undefined` when the view is the whole app. */
  workspace?: ApiWorkspace;
  /** The app's own name, for the button's tooltip — the tour is "of this app", not "of the app". */
  labelKey: TranslationKey;
  /** The same glyph the app rail gives the app, so a tour is recognisable as belonging to the icon
   * that opens it. Carried here rather than looked up per caller: two lists of the apps drift, and
   * the one in Settings is far from the one on the rail. */
  icon: LucideIcon;
}

/** Every app tour, in the order the app rail starts in — Settings offers them in that order too,
 * because a reader who knows where an app sits on the rail should not have to re-find it here. A new
 * app goes where it goes on the rail; Pipelines stays last, being a repository tab rather than an
 * app. */
export const APP_TOURS: AppTour[] = [
  { tour: "api", view: "api", workspace: "requests", labelKey: "tabbar.api", icon: Send },
  { tour: "db", view: "api", workspace: "database", labelKey: "tabbar.databases", icon: Database },
  { tour: "agents", view: "agents", labelKey: "tabbar.agents", icon: Bot },
  { tour: "stories", view: "stories", labelKey: "tabbar.stories", icon: ClipboardList },
  { tour: "remote", view: "remote", labelKey: "tabbar.remote", icon: MonitorSmartphone },
  { tour: "notes", view: "notes", labelKey: "tabbar.notes", icon: NotebookPen },
  { tour: "diagrams", view: "diagrams", labelKey: "tabbar.diagrams", icon: Workflow },
  { tour: "vault", view: "vault", labelKey: "tabbar.vault", icon: KeyRound },
  { tour: "chat", view: "chat", labelKey: "tabbar.chat", icon: MessagesSquare },
  { tour: "flows", view: "flows", labelKey: "tabbar.flows", icon: Waypoints },
  { tour: "architecture", view: "architecture", labelKey: "tabbar.architecture", icon: Network },
  // Last, and the only one on a repository-scoped view: the tab exists only where the repository
  // is linked to a host with CI, so the launcher offers this exactly where the screen is real.
  { tour: "pipelines", view: "pipelines", labelKey: "tabbar.pipelines", icon: Route },
];

/** The app tour for the current view, or `null` on the repository views (Pipelines aside) — which
 * are what the main tour is about, and so have no second tour to offer. */
export function appTourFor(view: MainView, workspace: ApiWorkspace): AppTour | null {
  return (
    APP_TOURS.find((entry) => entry.view === view && (entry.workspace ?? workspace) === workspace) ??
    null
  );
}
