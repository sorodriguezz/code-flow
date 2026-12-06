import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvEntry, EnvScan, EnvSource } from "../../lib/tauri/envCommands";
import type { Project } from "../../types/domain";

/**
 * What the tab says before anybody clicks anything — the part people got lost on. With no file it
 * has to teach (what it looks for, what the comparison looks like, the two ways out); with files
 * the cards have to carry the counts and say which one is on.
 */

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
// A static render reads a zustand store's *initial* state, whatever the test put in it since, so
// the store is stood in for by one object the test fills.
const env = vi.hoisted(() => ({ state: { byProject: {} as Record<string, unknown>, repoConfig: {} } }));
vi.mock("../../state/repoEnvStore", () => ({
  useRepoEnvStore: Object.assign((select: (s: typeof env.state) => unknown) => select(env.state), { getState: () => env.state }),
  globalPatterns: () => [],
}));

const { EnvView } = await import("./EnvView");
const { useWorkspaceStore } = await import("../../state/workspaceStore");

const project = { id: "p1", workspace_id: "w1", name: "sample", local_path: "/tmp/sample" } as Project;

const entry = (key: string, opts: Partial<EnvEntry> = {}): EnvEntry => ({ key, line: 1, empty: false, reference: null, refused: null, ...opts });

function source(path: string, environment: string, entries: EnvEntry[]): EnvSource {
  return {
    id: path,
    path,
    sub: null,
    format: "dotenv",
    group: "|dotenv",
    dir: "",
    family: "dotenv",
    environment,
    environmentAuto: environment,
    example: environment === "example",
    entries,
  };
}

function scanOf(sources: EnvSource[]): EnvScan {
  return {
    files: sources.map((s) => ({ path: s.path, format: s.format, manual: false, variables: s.entries.length, error: null })),
    sources,
    config: { patterns: [".env", ".env.*", "appsettings.json"], exclude: [], files: [], ignore: [], environments: {} },
    invalidPatterns: [],
    truncated: false,
  };
}

const read = (key: string) => ({ key, kind: "env" as const, hasDefault: false, places: [{ path: "src/a.ts", line: 1 }], count: 1 });

function render(scan: EnvScan, reads: ReturnType<typeof read>[]) {
  env.state.byProject = { p1: { scan, usage: { reads, filesScanned: 1, truncated: false }, loading: false, usageLoading: false, error: null } };
  return renderToStaticMarkup(<EnvView />);
}

/** The attribute, not the `disabled:` utilities every card's class carries. */
const DISABLED = ' disabled=""';

/** The opening tag of the card with this label — the label is the one truncating span of a card. */
function card(html: string, label: string): string {
  const at = html.indexOf(`class="truncate">${label}<`);
  expect(at, label).toBeGreaterThan(-1);
  return html.slice(0, at).split("<button").pop() ?? "";
}

beforeEach(() => {
  useWorkspaceStore.setState({ activeWorkspaceId: "w1", activeProjectId: "p1", projectsByWorkspace: { w1: [project] } });
});

describe("EnvView", () => {
  it("teaches when no file matched: patterns, an example, and the two ways out", () => {
    const html = render(scanOf([]), [read("DATABASE_URL"), read("LOG_LEVEL")]);
    expect(html).toContain("Variables");
    expect(html).toContain("which variable is missing from which file");
    expect(html).toContain("No variable files here yet");
    expect(html).toContain("appsettings.json");
    expect(html).toContain("API_BASE_URL");
    expect(html).toContain("Choose files");
    expect(html).toContain("Create .env.example from what the code reads");
    expect(html).toContain("the 2 variables");
    // No cards over nothing: five zeros would say less than the explanation.
    expect(html).not.toContain("Read by the code");
  });

  it("offers no example to write when the code reads nothing", () => {
    expect(render(scanOf([]), [])).not.toContain("Create .env.example");
  });

  it("shows the counts as cards, with every variable selected to begin with", () => {
    const html = render(
      scanOf([
        source(".env.example", "example", [entry("A", { empty: true })]),
        source(".env", "base", [entry("A"), entry("B", { empty: true })]),
        source(".env.production", "prod", [entry("A")]),
      ]),
      [read("A"), read("NOWHERE")],
    );
    expect(html).not.toContain("No variable files here yet");
    expect(card(html, "Variables")).toContain('aria-pressed="true"');
    expect(card(html, "Missing")).toContain('aria-pressed="false"');
    expect(card(html, "Missing")).not.toContain(DISABLED);
    // B is empty in a real file and absent from the other two.
    expect(card(html, "Empty")).not.toContain(DISABLED);
    expect(card(html, "Read by the code")).toContain('aria-pressed="false"');
    expect(html).toContain("In the cells");
  });

  it("does not let a count of zero be pressed", () => {
    const html = render(scanOf([source(".env.example", "example", [entry("A", { empty: true })]), source(".env", "base", [entry("A")])]), [read("A")]);
    expect(card(html, "Missing")).toContain(DISABLED);
    expect(card(html, "Empty")).toContain(DISABLED);
    expect(card(html, "Files")).not.toContain(DISABLED);
  });
});
