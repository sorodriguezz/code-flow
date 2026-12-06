import { beforeEach, describe, expect, it } from "vitest";
import { usePreferencesStore } from "./preferencesStore";
import { openCommitStatus, openReview, useReviewerViewStore } from "./reviewerViewStore";
import { liveView, useUiStore } from "./uiStore";

beforeEach(() => {
  useUiStore.setState({ activeView: "graph", lastRepoView: "graph", settingsOpen: false });
  usePreferencesStore.setState({ reviewerEnabled: true });
  useReviewerViewStore.setState({ section: "review", scope: "workspace", source: null, tab: "log", configOpen: false });
});

describe("the tab «Calidad» was", () => {
  it("opens the Revisor wherever its name still arrives from", () => {
    expect(liveView("quality")).toBe("reviewer");
    expect(liveView("editor")).toBe("editor");
    useUiStore.getState().setActiveView("quality" as never);
    expect(useUiStore.getState().activeView).toBe("reviewer");
  });

  // A flow's node, the tour: some writes go past `setActiveView`.
  it("is sent on when written straight onto the store, and is never the tab to return to", () => {
    useUiStore.setState({ activeView: "quality" as never });
    expect(useUiStore.getState().activeView).toBe("reviewer");
    useUiStore.getState().setActiveView("notes");
    useUiStore.getState().returnToRepo();
    expect(useUiStore.getState().activeView).toBe("reviewer");
  });
});

describe("going to «Estado del commit»", () => {
  it("opens the Revisor on its first screen, on the repository, on the check that was named", () => {
    openCommitStatus("contract");
    expect(useUiStore.getState().activeView).toBe("reviewer");
    expect(useReviewerViewStore.getState()).toMatchObject({ section: "status", scope: "repo", source: "contract" });
  });

  it("opens the setting that shows the tab while the tab is switched off", () => {
    usePreferencesStore.setState({ reviewerEnabled: false });
    openCommitStatus();
    expect(useUiStore.getState()).toMatchObject({ activeView: "graph", settingsOpen: true, settingsSection: "reviewer" });
    expect(useReviewerViewStore.getState().section).toBe("status");
  });

  it("leads from a check's row to the review, on its tab and with the stages open when asked", () => {
    openCommitStatus("deps");
    openReview("deps");
    expect(useReviewerViewStore.getState()).toMatchObject({ section: "review", tab: "deps", configOpen: false });
    openReview("issues", true);
    expect(useReviewerViewStore.getState()).toMatchObject({ section: "review", tab: "issues", configOpen: true });
  });
});
