import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  applyEditPlan: vi.fn(),
  pushToast: vi.fn(),
  refreshStatus: vi.fn(),
  requestTo: vi.fn(),
  respond: vi.fn(),
  owns: { value: true },
}));

vi.mock("../workspaceEdit", async (original) => ({
  ...(await original<typeof import("../workspaceEdit")>()),
  applyEditPlan: hoisted.applyEditPlan,
  defaultApplyDeps: () => ({}),
}));
vi.mock("../tauri/commands", () => ({ lspRespond: hoisted.respond }));
vi.mock("../../state/toastStore", () => ({ useToastStore: { getState: () => ({ pushToast: hoisted.pushToast }) } }));
vi.mock("../../state/repoStore", () => ({ useRepoStore: { getState: () => ({ refreshStatus: hoisted.refreshStatus }) } }));
vi.mock("../../state/languageStore", () => ({ translate: (key: string, params?: Record<string, unknown>) => `${key} ${JSON.stringify(params ?? {})}` }));
vi.mock("./client", () => ({
  currentRepoPath: () => "/repo",
  ownsServers: () => hoisted.owns.value,
  requestTo: hoisted.requestTo,
  capabilitiesOf: () => ({ codeActionProvider: { resolveProvider: true } }),
}));

import {
  answerApplyEdit,
  applyLspWorkspaceEdit,
  diagnosticsAt,
  forgetDiagnostics,
  isBareCommand,
  rangesTouch,
  rememberDiagnostics,
  runCodeAction,
} from "./codeActions";

const r = (l1: number, c1: number, l2: number, c2: number) => ({ start: { line: l1, character: c1 }, end: { line: l2, character: c2 } });
const ok = { applied: [{ path: "a.py", at: [], inBuffer: true }], changes: 1, conflicts: [], failed: [], checkpointId: null };

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.owns.value = true;
  hoisted.applyEditPlan.mockResolvedValue(ok);
  hoisted.respond.mockResolvedValue(undefined);
});

describe("diagnostics kept per server", () => {
  it("hands each server back what it published that touches the range, data included", () => {
    const ruff = { range: r(0, 7, 0, 9), message: "unused", data: { fix: 1 } } as never;
    const far = { range: r(9, 0, 9, 3), message: "far" } as never;
    rememberDiagnostics("p:ruff", "file:///repo/a.py", [ruff, far]);
    expect(diagnosticsAt("p:ruff", "file:///repo/a.py", r(0, 9, 0, 9))).toEqual([ruff]);
    expect(diagnosticsAt("p:pyright", "file:///repo/a.py", r(0, 9, 0, 9))).toEqual([]);
    forgetDiagnostics("p:ruff");
    expect(diagnosticsAt("p:ruff", "file:///repo/a.py", r(0, 9, 0, 9))).toEqual([]);
  });

  it("treats touching ranges as overlapping", () => {
    expect(rangesTouch(r(1, 0, 1, 4), r(1, 4, 1, 4))).toBe(true);
    expect(rangesTouch(r(1, 0, 1, 4), r(1, 5, 1, 6))).toBe(false);
    expect(rangesTouch(r(0, 0, 3, 0), r(2, 1, 2, 2))).toBe(true);
  });
});

describe("applying a server's edit", () => {
  it("plans it against the repository and applies it", async () => {
    const applied = await applyLspWorkspaceEdit({
      changes: { "file:///repo/a.py": [{ range: r(0, 0, 0, 0), newText: "from pathlib import Path\n" }] },
    });
    expect(applied).toBe(true);
    const plan = hoisted.applyEditPlan.mock.calls[0][0];
    expect(plan.files).toEqual([
      { path: "a.py", edits: [{ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }, text: "from pathlib import Path\n" }] },
    ]);
    expect(hoisted.pushToast).not.toHaveBeenCalled();
  });

  it("says which files it could not reach", async () => {
    hoisted.applyEditPlan.mockResolvedValue({ ...ok, applied: [], conflicts: ["b.py"], failed: [{ path: "c.py", error: "x" }] });
    expect(await applyLspWorkspaceEdit({ changes: { "file:///repo/b.py": [{ range: r(0, 0, 0, 0), newText: "x" }] } })).toBe(false);
    expect(hoisted.pushToast).toHaveBeenCalledWith(expect.stringContaining("b.py, c.py"), "error");
  });

  it("does nothing for an edit wholly outside the repository", async () => {
    expect(await applyLspWorkspaceEdit({ changes: { "file:///elsewhere/x.rs": [{ range: r(0, 0, 0, 0), newText: "x" }] } })).toBe(false);
    expect(hoisted.applyEditPlan).not.toHaveBeenCalled();
  });
});

describe("running a code action", () => {
  it("resolves an action that came without its edit, applies it, then runs its command", async () => {
    hoisted.requestTo.mockImplementation(async (_id: string, method: string) =>
      method === "codeAction/resolve"
        ? { title: "fix", edit: { changes: { "file:///repo/a.py": [{ range: r(0, 0, 0, 0), newText: "x" }] } }, command: { title: "c", command: "ruff.x" } }
        : null,
    );
    await runCodeAction("p:ruff", { title: "fix", data: 1 });
    expect(hoisted.requestTo.mock.calls.map((call) => call[1])).toEqual(["codeAction/resolve", "workspace/executeCommand"]);
    expect(hoisted.applyEditPlan).toHaveBeenCalledTimes(1);
  });

  it("sends a bare command straight to the server", async () => {
    const command = { title: "Organize", command: "pyright.organizeimports", arguments: ["file:///repo/a.py"] };
    expect(isBareCommand(command)).toBe(true);
    await runCodeAction("p:pyright", command);
    expect(hoisted.requestTo).toHaveBeenCalledWith("p:pyright", "workspace/executeCommand", {
      command: "pyright.organizeimports",
      arguments: ["file:///repo/a.py"],
    });
  });
});

describe("workspace/applyEdit", () => {
  const event = { session_id: "p:pyright", id: 7, params: { edit: { changes: { "file:///repo/a.py": [{ range: r(0, 0, 0, 0), newText: "x" }] } } } };

  it("applies and answers applied", async () => {
    await answerApplyEdit(event);
    expect(hoisted.respond).toHaveBeenCalledWith("p:pyright", 7, { applied: true });
  });

  it("is left to the window that owns the servers", async () => {
    hoisted.owns.value = false;
    await answerApplyEdit(event);
    expect(hoisted.applyEditPlan).not.toHaveBeenCalled();
    expect(hoisted.respond).not.toHaveBeenCalled();
  });
});
