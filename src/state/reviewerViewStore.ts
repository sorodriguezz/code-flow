import { create } from "zustand";
import type { QualitySource } from "../types/quality";
import { usePreferencesStore } from "./preferencesStore";
import { useUiStore } from "./uiStore";

/**
 * What the Revisor tab is showing. In a store rather than in the view because the rest of the app
 * sends people to a precise place in it: the pull request form to «Estado del commit», a check in
 * a thread to its row there, a row there to the review's issues or its dependencies.
 *
 * Nothing here is remembered across launches: the tab opens on «Estado del commit» each time,
 * which is the question it answers first — where does this commit stand.
 */

/** «Estado del commit»: every check on the commit in view. «Revisión»: the pipeline — build, tests,
 *  SonarQube, Quality Gate — and its report. */
export type ReviewerSection = "status" | "review";

/** «Estado del commit» for the open repository, or for every repository of the workspace. */
export type StatusScope = "repo" | "workspace";

export type ReviewTab = "issues" | "hotspots" | "tests" | "coverage" | "deps" | "log";

interface ReviewerViewState {
  section: ReviewerSection;
  scope: StatusScope;
  /** The check open in «Estado del commit»; `null` is the first of the list. */
  source: QualitySource | null;
  tab: ReviewTab;
  /** The repository's stages panel, open over the review. */
  configOpen: boolean;
  setSection: (section: ReviewerSection) => void;
  setScope: (scope: StatusScope) => void;
  setSource: (source: QualitySource | null) => void;
  setTab: (tab: ReviewTab) => void;
  setConfigOpen: (open: boolean) => void;
}

export const useReviewerViewStore = create<ReviewerViewState>((set) => ({
  section: "status",
  scope: "repo",
  source: null,
  tab: "issues",
  configOpen: false,
  setSection: (section) => set({ section }),
  setScope: (scope) => set({ scope }),
  setSource: (source) => set({ source }),
  setTab: (tab) => set({ tab }),
  setConfigOpen: (configOpen) => set({ configOpen }),
}));

/** Brings the Revisor tab up — or, while it is switched off, the setting that switches it on: the
 *  way to the tab is the way to the switch, as its shortcut does. */
function showTab(): void {
  if (usePreferencesStore.getState().reviewerEnabled) useUiStore.getState().setActiveView("reviewer");
  else useUiStore.getState().openSettings("reviewer");
}

/** Opens «Estado del commit» of the repository in view, on one check when the caller names it. */
export function openCommitStatus(source: QualitySource | null = null): void {
  useReviewerViewStore.setState({ section: "status", scope: "repo", source });
  showTab();
}

/** Opens the review on one of its tabs, with the stages panel open when what is missing is there. */
export function openReview(tab: ReviewTab = "issues", config = false): void {
  useReviewerViewStore.setState((state) => ({ section: "review", tab, configOpen: config || state.configOpen }));
  showTab();
}
