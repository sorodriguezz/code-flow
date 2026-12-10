import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/** A memory can hold in one, several or every workspace: the picker shows which, by name. */

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("../../state/languageStore", () => ({
  useT: () => (key: string, vars?: Record<string, string>) => (vars?.n ? `${key}:${vars.n}` : key),
  translate: (key: string) => key,
  useLanguageStore: (select: (s: { language: string }) => unknown) => select({ language: "en" }),
}));
const state = { workspaces: [{ id: "w1", name: "Uno" }, { id: "w2", name: "Dos" }, { id: "w3", name: "Tres" }] };
vi.mock("../../state/workspaceStore", () => ({ useWorkspaceStore: (select: (s: typeof state) => unknown) => select(state) }));

const { WorkspacePicker } = await import("./AiMemorySettings");

describe("WorkspacePicker", () => {
  it("names the workspaces a memory holds in and says it holds only there", () => {
    const html = renderToStaticMarkup(<WorkspacePicker value={["w1", "w3"]} onChange={() => {}} />);
    expect(html).toContain("Uno");
    expect(html).toContain("Tres");
    expect(html).not.toContain("Dos");
    expect(html).toContain("memory.workspacesOnly:2");
  });

  it("with none checked, says it holds everywhere", () => {
    const html = renderToStaticMarkup(<WorkspacePicker value={[]} onChange={() => {}} />);
    expect(html).toContain("memory.workspacesEverywhere");
    expect(html).toContain("memory.workspacesAll");
  });

  it("is not shown when there is only one workspace", () => {
    state.workspaces = [{ id: "w1", name: "Uno" }];
    expect(renderToStaticMarkup(<WorkspacePicker value={["w1"]} onChange={() => {}} />)).toBe("");
  });
});
