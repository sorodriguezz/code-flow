import { describe, expect, it, vi } from "vitest";

vi.mock("./editorIslands", () => ({ focusEditorOn: vi.fn(), openInMainWindow: vi.fn() }));
vi.mock("./windowIdentity", () => ({ WINDOW: { main: true } }));
vi.mock("../state/uiStore", () => ({ useUiStore: { getState: () => ({ openInEditor: vi.fn() }) } }));
vi.mock("../state/toastStore", () => ({ pushErrorToast: vi.fn() }));
vi.mock("../state/languageStore", () => ({ translate: (key: string) => key }));
vi.mock("./tauri/commands", () => ({ listRepoFiles: vi.fn(), statEditorFile: vi.fn() }));
vi.mock("../state/workspaceStore", () => ({ useWorkspaceStore: { getState: () => ({ projectsByWorkspace: {} }) } }));

import { findByName, locateRepoFile, locateWorkspaceFile } from "./openRepoFile";

const projects = [
  { id: "api", local_path: "/work/acme/api" },
  { id: "web", local_path: "/work/acme/web/" },
  { id: "nested", local_path: "/work/acme/api/packages/core" },
];

describe("locateRepoFile", () => {
  it("finds the project that contains an absolute path", () => {
    expect(locateRepoFile("/work/acme/web/src/app.ts", projects)).toEqual({ projectId: "web", relPath: "src/app.ts" });
  });

  it("prefers the deepest project for a nested repository", () => {
    expect(locateRepoFile("/work/acme/api/packages/core/index.ts", projects)).toEqual({ projectId: "nested", relPath: "index.ts" });
  });

  it("does not match a sibling folder that only shares a prefix", () => {
    expect(locateRepoFile("/work/acme/api-old/src/a.ts", projects)).toBeNull();
  });

  it("reads a relative path against the chat's own repository", () => {
    expect(locateRepoFile("./src/orders.ts", projects, "api")).toEqual({ projectId: "api", relPath: "src/orders.ts" });
    expect(locateRepoFile("README.md", projects, "api")).toEqual({ projectId: "api", relPath: "README.md" });
  });

  it("reads a workspace chat's path by the repository folder in front of it", () => {
    expect(locateRepoFile("web/src/app.ts", projects)).toEqual({ projectId: "web", relPath: "src/app.ts" });
    expect(locateRepoFile("src/app.ts", projects)).toBeNull();
    expect(locateRepoFile("app.ts", projects)).toBeNull();
  });

  it("refuses what is outside every repository or climbs out of one", () => {
    expect(locateRepoFile("/etc/hosts", projects)).toBeNull();
    expect(locateRepoFile("~/notes.txt", projects, "api")).toBeNull();
    expect(locateRepoFile("../other/a.ts", projects, "api")).toBeNull();
    expect(locateRepoFile("", projects, "api")).toBeNull();
  });

  it("handles Windows paths", () => {
    const win = [{ id: "svc", local_path: "C:\\work\\svc" }];
    expect(locateRepoFile("c:\\work\\svc\\src\\main.rs", win)).toEqual({ projectId: "svc", relPath: "src/main.rs" });
  });
});

describe("locateWorkspaceFile", () => {
  it("lets the repository in front of a path decide, whatever the editor has open", () => {
    expect(locateWorkspaceFile("web/src/app.ts", projects, "api")).toEqual({ projectId: "web", relPath: "src/app.ts" });
    expect(locateWorkspaceFile("/work/acme/web/src/app.ts", projects, "api")).toEqual({ projectId: "web", relPath: "src/app.ts" });
  });

  it("falls to the editor's repository for a path that names none", () => {
    expect(locateWorkspaceFile("src/orders.ts", projects, "api")).toEqual({ projectId: "api", relPath: "src/orders.ts" });
  });

  it("does not guess among several repositories", () => {
    expect(locateWorkspaceFile("src/orders.ts", projects, null)).toBeNull();
    expect(locateWorkspaceFile("src/orders.ts", projects, "elsewhere")).toBeNull();
  });

  it("takes the workspace's only repository when there is one", () => {
    expect(locateWorkspaceFile("src/orders.ts", [projects[0]], null)).toEqual({ projectId: "api", relPath: "src/orders.ts" });
  });

  it("never falls back for an absolute path outside the workspace", () => {
    expect(locateWorkspaceFile("/etc/hosts", projects, "api")).toBeNull();
  });
});

describe("findByName", () => {
  const listings = [
    { projectId: "api", files: ["README.md", "src/app.ts"] },
    { projectId: "docs", files: ["changes/old/2026-11-30-send-to-core.md", "changes/2026-11-30-send-to-core.md"] },
  ];

  it("finds a bare name wherever it lives, the shortest path in the first repository that has it", () => {
    expect(findByName("2026-11-30-send-to-core.md", listings)).toEqual({ projectId: "docs", relPath: "changes/2026-11-30-send-to-core.md" });
    expect(findByName("README.md", listings)).toEqual({ projectId: "api", relPath: "README.md" });
  });

  it("matches a partial path on whole segments only", () => {
    expect(findByName("old/2026-11-30-send-to-core.md", listings)).toEqual({
      projectId: "docs",
      relPath: "changes/old/2026-11-30-send-to-core.md",
    });
    expect(findByName("app.ts", [{ projectId: "x", files: ["src/myapp.ts"] }])).toBeNull();
  });

  it("says nothing for a name no repository has, an absolute path or one that climbs out", () => {
    expect(findByName("missing.md", listings)).toBeNull();
    expect(findByName("/etc/hosts", listings)).toBeNull();
    expect(findByName("../README.md", listings)).toBeNull();
  });
});
