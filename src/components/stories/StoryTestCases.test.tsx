import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StoryDraft } from "../../types/domain";
import type { CriterionCoverage, RepoTests, StoryCases, StoryTestCase } from "../../types/storyTests";
import { StoryTestCases } from "./StoryTestCases";

// A server render reads a zustand store's *initial* state, so the store is stood in for by a plain
// object the component selects from.
const seen = vi.hoisted(() => ({ state: { byStory: {}, generating: {}, generatingSince: {}, running: {}, busy: {} } as Record<string, Record<string, unknown>> }));

vi.mock("../../state/storyTestsStore", () => ({
  useStoryTestsStore: Object.assign((select: (state: unknown) => unknown) => select(seen.state), { getState: () => seen.state }),
}));

vi.mock("../../state/languageStore", () => ({
  useT: () => (key: string, params?: Record<string, string | number>) => (params ? `${key}(${Object.values(params).join(",")})` : key),
  useLanguageStore: (select: (state: { language: string }) => unknown) => select({ language: "es" }),
}));

const story = { id: "s1", title: "Ver mis pedidos", narrative: "Como cliente quiero ver mis pedidos para saber cuándo llegan", acceptance_criteria: "[]" } as StoryDraft;

const testCase = (fields: Partial<StoryTestCase>): StoryTestCase => ({
  id: "c1",
  storyId: "s1",
  seq: 0,
  criterionIndex: 0,
  criterionText: "Dado un cliente con pedidos",
  title: "La lista sale ordenada",
  steps: "Dado ana@example.com con 3 pedidos",
  kind: "e2e",
  status: "accepted",
  origin: "ai",
  projectId: "p1",
  testPath: "",
  writeRequestedAt: "",
  result: "",
  resultBy: "",
  resultNote: "",
  resultOutput: "",
  resultCommand: "",
  resultBranch: "",
  resultSha: "",
  resultDirty: false,
  resultAt: "",
  resultRunId: "",
  defectUid: "",
  defectKey: "",
  defectUrl: "",
  defectAt: "",
  createdAt: "",
  updatedAt: "",
  tie: "exact",
  criterion: 0,
  standing: "none",
  ...fields,
});

const criterion = (index: number, state: CriterionCoverage["state"]): CriterionCoverage => ({ index, text: `Criterio ${index + 1}`, state, cases: 0, proposed: 0, drifted: false });

const web: RepoTests = { projectId: "p1", name: "tienda-web", branch: "main", sha: "0123456789abcdef", runners: [{ kind: "playwright", cwd: "", exec: "npx" }], other: [], runs: ["e2e"] };

const view = (fields: Partial<StoryCases>): StoryCases => ({
  storyId: "s1",
  cases: [],
  criteria: [criterion(0, "uncovered")],
  summary: { criteria: 1, passing: 0, failing: 0, unproven: 0, uncovered: 1, cases: 0, proposed: 0, orphans: 0 },
  repos: [web],
  missingFiles: [],
  running: false,
  ...fields,
});

const render = (cases: StoryCases) => {
  seen.state.byStory = { s1: cases };
  return renderToStaticMarkup(<StoryTestCases batchId="sb1" story={story} />);
};

const buttons = (markup: string) => (markup.match(/<button[^>]*>[\s\S]*?<\/button>/g) ?? []).map((button) => button.replace(/<[^>]+>/g, ""));

describe("a story's test cases in its card", () => {
  beforeEach(() => {
    seen.state = { byStory: {}, generating: {}, generatingSince: {}, running: {}, busy: {} };
  });

  it("says a criterion with no case is not covered, and how the repository tests", () => {
    const markup = render(view({}));
    expect(markup).toContain("stories.tests.noCases");
    expect(markup).toContain("stories.tests.state.uncovered");
    expect(markup).toContain("stories.tests.repoRuns(tienda-web,Playwright,01234567,main)");
    expect(buttons(markup)).toContain("stories.tests.generate");
    expect(buttons(markup)).not.toContain("stories.tests.runAll");
  });

  it("offers a proposal to be accepted, edited or discarded — and nothing that would run it", () => {
    const markup = render(view({ cases: [testCase({ status: "proposed" })], summary: { criteria: 1, passing: 0, failing: 0, unproven: 0, uncovered: 1, cases: 0, proposed: 1, orphans: 0 } }));
    const offered = buttons(markup);
    expect(offered).toEqual(expect.arrayContaining(["stories.tests.accept", "stories.tests.edit", "stories.tests.discard", "stories.tests.acceptAll"]));
    expect(offered).not.toContain("stories.tests.write");
    expect(offered).not.toContain("stories.tests.run");
    expect(markup).toContain("stories.tests.proposal");
  });

  it("hands an accepted case with no test to the chat, and runs one that has its file", () => {
    const unwritten = buttons(render(view({ cases: [testCase({})] })));
    expect(unwritten).toContain("stories.tests.write");
    expect(unwritten).not.toContain("stories.tests.run");

    const written = render(view({ cases: [testCase({ testPath: "e2e/pedidos.spec.ts" })] }));
    expect(buttons(written)).toEqual(expect.arrayContaining(["stories.tests.run", "stories.tests.runAll"]));
    expect(buttons(written)).not.toContain("stories.tests.write");
    expect(written).toContain("e2e/pedidos.spec.ts");
  });

  it("says a pass on an earlier commit is not a pass on this one", () => {
    const stale = render(view({ cases: [testCase({ testPath: "e2e/pedidos.spec.ts", result: "passed", resultBy: "runner", resultSha: "aaaaaaaabbbb", standing: "stale" })], criteria: [criterion(0, "unproven")] }));
    expect(stale).toContain("stories.tests.result.passedStale");
    expect(stale).toContain("stories.tests.state.unproven");
    expect(stale).not.toContain("stories.tests.result.passedCurrent");

    const current = render(view({ cases: [testCase({ testPath: "e2e/pedidos.spec.ts", result: "passed", resultBy: "runner", resultSha: "0123456789ab", standing: "current" })], criteria: [criterion(0, "passing")] }));
    expect(current).toContain("stories.tests.result.passedCurrent");
  });

  it("shows what a failing test printed and offers to report it, once", () => {
    const failing = testCase({ testPath: "e2e/pedidos.spec.ts", result: "failed", resultBy: "runner", resultSha: "0123456789ab", standing: "current", resultOutput: "Error: expected «Aún no tienes pedidos»", resultDirty: true });
    const markup = render(view({ cases: [failing], criteria: [criterion(0, "failing")] }));
    expect(markup).toContain("stories.tests.result.failedCurrent");
    expect(markup).toContain("Error: expected «Aún no tienes pedidos»");
    expect(markup).toContain("stories.tests.dirty");
    expect(buttons(markup)).toContain("stories.tests.reportDefect");

    const reported = render(view({ cases: [{ ...failing, defectKey: "ACME-31", defectUrl: "https://example.com/browse/ACME-31" }], criteria: [criterion(0, "failing")] }));
    expect(buttons(reported)).not.toContain("stories.tests.reportDefect");
    expect(reported).toContain("stories.tests.defectOpen(ACME-31)");
  });

  it("lets a person mark a manual case, and says a mark is a person's", () => {
    const manual = testCase({ kind: "manual", projectId: "" });
    const offered = buttons(render(view({ cases: [manual] })));
    expect(offered).toEqual(expect.arrayContaining(["stories.tests.markPassed", "stories.tests.markFailed"]));
    expect(offered).not.toContain("stories.tests.write");
    expect(offered).not.toContain("stories.tests.run");

    const marked = render(view({ cases: [{ ...manual, result: "passed", resultBy: "person", resultNote: "Se ve bien en móvil", standing: "current" }] }));
    expect(marked).toContain("stories.tests.byPerson");
    expect(marked).toContain("Se ve bien en móvil");
    // No repository, so no commit: it claims nothing about one.
    expect(marked).toContain("stories.tests.result.passed ");
    expect(marked).not.toContain("stories.tests.result.passedCurrent");
  });

  it("says plainly when the repository tests with something CodeFlow does not run", () => {
    const worker: RepoTests = { projectId: "p2", name: "pedidos-worker", branch: "main", sha: "", runners: [], other: ["Python (pytest / unittest)"], runs: [] };
    const markup = render(view({ repos: [worker], cases: [testCase({ kind: "unit", projectId: "" })] }));
    expect(markup).toContain("stories.tests.repoOther(pedidos-worker,Python (pytest / unittest))");
    expect(buttons(markup)).not.toContain("stories.tests.write");

    const none = render(view({ repos: [] }));
    expect(none).toContain("stories.tests.repoNone");
  });

  it("warns that a case written for a reworded criterion does not count, and sets apart the ones with no criterion", () => {
    const drifted = testCase({ id: "c2", tie: "drifted" });
    const orphan = testCase({ id: "c3", title: "Caso sin criterio", tie: "orphan", criterion: null });
    const markup = render(view({ cases: [drifted, orphan] }));
    expect(markup).toContain("stories.tests.drifted");
    expect(buttons(markup)).toContain("stories.tests.stillValid");
    expect(markup).toContain("stories.tests.orphans");
    expect(markup).toContain("Caso sin criterio");
  });
});
