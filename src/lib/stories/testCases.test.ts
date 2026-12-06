import { describe, expect, it } from "vitest";
import type { CoverageSummary, CriterionCoverage, RepoTests, StoryTestCase } from "../../types/storyTests";
import { caseMarker, coverageBadge, coverageParts, defectDraft, defectTypeValue, groupByCriterion, headline, pickDefectType, runnerFor, writeTarget, writeTestPrompt } from "./testCases";

/** The key and its parameters, so what a text is built from is read without a dictionary. */
const t = (key: string, params?: Record<string, string | number>) =>
  params
    ? `${key}(${Object.entries(params)
        .map(([name, value]) => `${name}=${value}`)
        .join(",")})`
    : key;

const testCase = (fields: Partial<StoryTestCase> = {}): StoryTestCase => ({
  id: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
  storyId: "s1",
  seq: 0,
  criterionIndex: 0,
  criterionText: "Dado un cliente con pedidos\nCuando abre «Mis pedidos»\nEntonces ve la lista ordenada por fecha",
  title: "La lista sale ordenada",
  steps: "Dado ana@example.com con 3 pedidos\nCuando abre «Mis pedidos»\nEntonces el más reciente va primero",
  kind: "e2e",
  status: "accepted",
  origin: "ai",
  projectId: "",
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

const criterion = (index: number, fields: Partial<CriterionCoverage> = {}): CriterionCoverage => ({ index, text: `Criterio ${index + 1}\nsegunda línea`, state: "uncovered", cases: 0, proposed: 0, drifted: false, ...fields });

const summary = (fields: Partial<CoverageSummary> = {}): CoverageSummary => ({ criteria: 3, passing: 0, failing: 0, unproven: 0, uncovered: 3, cases: 0, proposed: 0, orphans: 0, ...fields });

const repo = (fields: Partial<RepoTests> = {}): RepoTests => ({ projectId: "p1", name: "tienda-web", branch: "main", sha: "0123456789abcdef", runners: [], other: [], runs: [], ...fields });

describe("cases under their criteria", () => {
  it("puts each case under the criterion it belongs to now, and apart the ones whose criterion is gone", () => {
    const cases = [testCase({ id: "a", criterion: 1 }), testCase({ id: "b", criterion: 0 }), testCase({ id: "c", criterion: null, tie: "orphan" }), testCase({ id: "d", criterion: 1 })];
    const { groups, orphans } = groupByCriterion({ cases, criteria: [criterion(0), criterion(1), criterion(2)] });
    expect(groups.map((group) => group.cases.map((c) => c.id))).toEqual([["b"], ["a", "d"], []]);
    expect(orphans.map((c) => c.id)).toEqual(["c"]);
  });

  it("reads a criterion's first written line as its heading", () => {
    expect(headline("\n  Dado un cliente con pedidos  \nCuando abre «Mis pedidos»")).toBe("Dado un cliente con pedidos");
    expect(headline("   ")).toBe("");
  });
});

describe("a story's coverage in words", () => {
  it("says the worst news first and leaves out what counts nothing", () => {
    expect(coverageParts(summary({ passing: 1, failing: 1, uncovered: 1, cases: 2 }))).toEqual([
      { state: "failing", count: 1 },
      { state: "uncovered", count: 1 },
      { state: "passing", count: 1 },
    ]);
    expect(coverageParts(summary({ criteria: 0, uncovered: 0 }))).toEqual([]);
  });

  it("says nothing on a closed card until the story has a case, and never calls it proved while one fails", () => {
    expect(coverageBadge(undefined)).toBeNull();
    expect(coverageBadge(summary())).toBeNull();
    expect(coverageBadge(summary({ criteria: 0, uncovered: 0, cases: 2 }))).toBeNull();
    // Proposals alone prove nothing, but there is something to review.
    expect(coverageBadge(summary({ proposed: 4 }))).toEqual({ passing: 0, criteria: 3, tone: "neutral" });
    expect(coverageBadge(summary({ passing: 3, uncovered: 0, cases: 3 }))).toEqual({ passing: 3, criteria: 3, tone: "ok" });
    expect(coverageBadge(summary({ passing: 2, failing: 1, uncovered: 0, cases: 3 }))?.tone).toBe("bad");
    expect(coverageBadge(summary({ passing: 1, uncovered: 2, cases: 1 }))?.tone).toBe("warn");
    expect(coverageBadge(summary({ unproven: 1, uncovered: 2, cases: 1 }))?.tone).toBe("warn");
  });
});

describe("where a case's test would be written", () => {
  const web = repo({
    runners: [
      { kind: "vitest", cwd: "packages/ui", exec: "pnpm exec" },
      { kind: "vitest", cwd: "", exec: "pnpm exec" },
      { kind: "playwright", cwd: "apps/web", exec: "pnpm exec" },
    ],
  });
  const api = repo({ projectId: "p2", name: "pedidos-api", runners: [{ kind: "jest", cwd: "", exec: "npx" }] });
  const worker = repo({ projectId: "p3", name: "pedidos-worker", other: ["Python (pytest / unittest)"] });

  it("takes the runner that fits the kind, nearest the repository's root", () => {
    expect(runnerFor(web, "e2e")).toEqual({ kind: "playwright", cwd: "apps/web", exec: "pnpm exec" });
    expect(runnerFor(web, "unit")?.cwd).toBe("");
    expect(runnerFor(api, "integration")?.kind).toBe("jest");
    expect(runnerFor(api, "e2e")).toBeNull();
    expect(runnerFor(web, "manual")).toBeNull();
  });

  it("prefers the case's own repository, else the first that can run its kind", () => {
    const own = writeTarget([web, api], { kind: "unit", projectId: "p2" });
    expect("repo" in own && own.repo.name).toBe("pedidos-api");
    const first = writeTarget([api, web], { kind: "e2e", projectId: "" });
    expect("repo" in first && [first.repo.name, first.runner.kind]).toEqual(["tienda-web", "playwright"]);
  });

  it("says why a test cannot be written, naming what the repository uses instead", () => {
    expect(writeTarget([web], { kind: "manual", projectId: "" })).toEqual({ blocked: "manual", other: [] });
    expect(writeTarget([], { kind: "unit", projectId: "" })).toEqual({ blocked: "noRepo", other: [] });
    expect(writeTarget([worker, api], { kind: "e2e", projectId: "" })).toEqual({ blocked: "noRunner", other: ["Python (pytest / unittest)"] });
  });
});

describe("the message handed to the repository's chat", () => {
  it("marks a case the way the backend looks for it", () => {
    // The same sample as `detect::marker` in src-tauri/src/story_tests/detect.rs.
    expect(caseMarker("1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d")).toBe("codeflow:case=1a2b3c4d");
    expect(caseMarker("ab-cd")).toBe("codeflow:case=abcd");
  });

  it("carries the story, each case with its criterion as it reads now and its marker — and nothing of the repository", () => {
    const second = testCase({ id: "9f8e7d6c-0000-4000-8000-000000000000", title: "Mensaje sin pedidos", steps: "", kind: "integration", criterion: 1, criterionText: "texto de antes" });
    const text = writeTestPrompt(t, {
      storyTitle: " Ver mis pedidos ",
      narrative: "Como cliente quiero ver mis pedidos para saber cuándo llegan",
      criteria: ["Dado un cliente con pedidos", "Dado un cliente sin pedidos"],
      cases: [testCase(), second],
      runner: { kind: "playwright", cwd: "apps/web", exec: "pnpm exec" },
    });
    const lines = text.split("\n");
    expect(lines[0]).toBe("stories.tests.prompt.introMany(runner=Playwright,where=stories.tests.prompt.inFolder(folder=apps/web),n=2)");
    expect(lines).toContain("stories.tests.prompt.story: Ver mis pedidos");
    expect(lines).toContain("Como cliente quiero ver mis pedidos para saber cuándo llegan");
    expect(lines).toContain("stories.tests.prompt.case 1: La lista sale ordenada (stories.tests.kind.e2e)");
    expect(lines).toContain("stories.tests.prompt.marker: codeflow:case=1a2b3c4d");
    expect(lines).toContain("stories.tests.prompt.case 2: Mensaje sin pedidos (stories.tests.kind.integration)");
    // The criterion as the story has it now, not as the case remembers it.
    expect(lines).toContain("Dado un cliente sin pedidos");
    expect(text).not.toContain("texto de antes");
    expect(lines).toContain("stories.tests.prompt.marker: codeflow:case=9f8e7d6c");
    // A case with no steps has no «Pasos» heading of its own.
    expect(lines.filter((line) => line === "stories.tests.prompt.steps:")).toHaveLength(1);
    expect(lines[lines.length - 1]).toBe("stories.tests.prompt.rules(runner=Playwright)");
  });

  it("speaks of one case as one, at the repository's root", () => {
    const text = writeTestPrompt(t, { storyTitle: "Ver mis pedidos", narrative: "", criteria: [], cases: [testCase({ criterion: null })], runner: { kind: "vitest", cwd: "", exec: "npx" } });
    expect(text.split("\n")[0]).toBe("stories.tests.prompt.introOne(runner=Vitest,where=,n=1)");
    // Its criterion is gone from the story: the text it was written for stands in.
    expect(text).toContain("Entonces ve la lista ordenada por fecha");
  });
});

describe("the defect of a failed case", () => {
  const failed = testCase({
    result: "failed",
    resultBy: "runner",
    resultCommand: 'pnpm exec playwright test "e2e/pedidos.spec.ts" --reporter=line',
    resultOutput: "Error: expected «Aún no tienes pedidos»",
    resultSha: "0123456789abcdef0123",
    resultBranch: "main",
    resultDirty: true,
    testPath: "e2e/pedidos.spec.ts",
  });

  it("carries the story, the criterion, the steps, what failed and the commit", () => {
    const { title, body } = defectDraft(t, {
      storyTitle: "Ver mis pedidos",
      narrative: "Como cliente quiero ver mis pedidos",
      storyKey: "ACME-12",
      storyUrl: "https://example.com/browse/ACME-12",
      criterion: "Dado un cliente con pedidos",
      testCase: failed,
      repoName: "tienda-web",
      when: "hoy",
    });
    expect(title).toBe("stories.tests.defect.title(case=La lista sale ordenada)");
    const lines = body.split("\n");
    expect(lines[0]).toBe("stories.tests.defect.story: Ver mis pedidos · ACME-12");
    expect(lines[1]).toBe("https://example.com/browse/ACME-12");
    expect(lines).toContain("Dado un cliente con pedidos");
    expect(lines).toContain("stories.tests.defect.case (stories.tests.kind.e2e): La lista sale ordenada");
    expect(lines).toContain("Entonces el más reciente va primero");
    expect(lines).toContain('stories.tests.defect.result: stories.tests.defect.byRunner(command=pnpm exec playwright test "e2e/pedidos.spec.ts" --reporter=line) · hoy');
    expect(lines).toContain("stories.tests.defect.commit: 01234567 · main · tienda-web (stories.tests.dirty)");
    expect(lines).toContain("stories.tests.defect.file: e2e/pedidos.spec.ts");
    expect(lines[lines.length - 1]).toBe("Error: expected «Aún no tienes pedidos»");
  });

  it("says a mark by hand is a person's, with the note, and names no commit it does not have", () => {
    const marked = testCase({ kind: "manual", result: "failed", resultBy: "person", resultNote: "No aparece el número en móvil", steps: "" });
    const { body } = defectDraft(t, { storyTitle: "Ver mis pedidos", narrative: "", storyKey: "", storyUrl: "", criterion: "Dado un pedido enviado", testCase: marked, repoName: "", when: "" });
    expect(body).toContain("stories.tests.defect.result: stories.tests.defect.byPerson");
    expect(body).toContain("stories.tests.defect.note:\nNo aparece el número en móvil");
    expect(body).not.toContain("stories.tests.defect.commit");
    expect(body).not.toContain("stories.tests.defect.output");
    expect(body.split("\n")[0]).toBe("stories.tests.defect.story: Ver mis pedidos");
  });

  it("keeps the end of a long output, where the failure is", () => {
    const long = testCase({ result: "failed", resultBy: "runner", resultOutput: `${"x".repeat(5000)}FIN` });
    const { body } = defectDraft(t, { storyTitle: "x", narrative: "", storyKey: "", storyUrl: "", criterion: "c", testCase: long, repoName: "", when: "" });
    const output = body.split("\n").pop() ?? "";
    expect(output.startsWith("…")).toBe(true);
    expect(output.endsWith("FIN")).toBe(true);
    expect(output.length).toBe(3001);
  });
});

describe("the type a defect is reported as", () => {
  const types = [
    { name: "User Story", reference_name: "Microsoft.VSTS.WorkItemTypes.UserStory" },
    { name: "Bug", reference_name: "Microsoft.VSTS.WorkItemTypes.Bug" },
  ];

  it("addresses a type by its name on Azure and by its id everywhere else", () => {
    expect(defectTypeValue(types[1], "azure")).toBe("Bug");
    expect(defectTypeValue(types[1], "")).toBe("Bug");
    expect(defectTypeValue({ name: "Error", reference_name: "10004" }, "jira")).toBe("10004");
  });

  it("picks the board's own word for a bug, never a sub-task, else what the stories publish as", () => {
    expect(pickDefectType(types, "azure", "User Story")).toBe("Bug");
    expect(pickDefectType([{ name: "Historia", reference_name: "1" }, { name: "Defectos", reference_name: "7" }], "jira", "1")).toBe("7");
    expect(pickDefectType([{ name: "Incidente", reference_name: "3" }], "jira", "1")).toBe("3");
    expect(pickDefectType([{ name: "Bug de subtarea", reference_name: "9", subtask: true }], "jira", "1")).toBe("1");
    expect(pickDefectType([{ name: "Debugging notes", reference_name: "4" }], "github", "")).toBe("");
  });
});
