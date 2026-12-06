import { afterEach, describe, expect, it } from "vitest";
import { setEditorContextProvider } from "./editorContext";
import { workspaceEditorState } from "./wsChatEditor";

const open = { activePath: "src/app.ts", cursorLine: 4, unsaved: [], diagnostics: [] };

describe("workspaceEditorState", () => {
  afterEach(() => {
    setEditorContextProvider("p1", null);
    setEditorContextProvider("p2", null);
  });

  it("sends the editor's state while the Editor is on screen", () => {
    setEditorContextProvider("p1", () => open);
    const at = { view: "editor", projectId: "p1", workspaceProjects: ["p1", "p2"], scope: null };
    expect(workspaceEditorState(at, "¿qué hace esto?")).toEqual({ projectId: "p1", context: open });
  });

  it("sends nothing from a view nobody is looking at", () => {
    setEditorContextProvider("p1", () => open);
    expect(workspaceEditorState({ view: "changes", projectId: "p1", workspaceProjects: ["p1"], scope: null }, "x")).toBeNull();
  });

  it("sends nothing of a repository outside the workspace or left out of the turn", () => {
    setEditorContextProvider("p1", () => open);
    expect(workspaceEditorState({ view: "editor", projectId: "p1", workspaceProjects: ["p2"], scope: null }, "x")).toBeNull();
    expect(workspaceEditorState({ view: "editor", projectId: "p1", workspaceProjects: ["p1", "p2"], scope: ["p2"] }, "x")).toBeNull();
    expect(workspaceEditorState({ view: "editor", projectId: "p1", workspaceProjects: ["p1", "p2"], scope: ["p1"] }, "x")).not.toBeNull();
  });

  it("sends nothing when no editor is open for the repository, or it has nothing open", () => {
    expect(workspaceEditorState({ view: "editor", projectId: "p1", workspaceProjects: ["p1"], scope: null }, "x")).toBeNull();
    setEditorContextProvider("p1", () => ({ unsaved: [], diagnostics: [] }));
    expect(workspaceEditorState({ view: "editor", projectId: "p1", workspaceProjects: ["p1"], scope: null }, "x")).toBeNull();
  });
});
