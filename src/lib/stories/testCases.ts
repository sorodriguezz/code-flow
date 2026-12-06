/**
 * «De la historia a la prueba» — what the story's card decides without the backend: how cases sit
 * under their criteria, which repository and runner a case would be written with, the message
 * handed to the repository's chat, and the text of a defect.
 *
 * Coverage itself (which criterion passes on the commit in view) is decided once, in
 * `src-tauri/src/story_tests/coverage.rs`, and arrives already read.
 */
import type { ChipTone } from "../../components/common/recipes";
import type { TranslationKey } from "../i18n/translations";
import type { CaseKind, CoverageSummary, CriterionCoverage, CriterionState, RepoTests, RunnerKind, StoryCases, StoryTestCase, TestRunner } from "../../types/storyTests";

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

export const KIND_LABEL: Record<CaseKind, TranslationKey> = {
  unit: "stories.tests.kind.unit",
  integration: "stories.tests.kind.integration",
  e2e: "stories.tests.kind.e2e",
  manual: "stories.tests.kind.manual",
};

export const STATE_LABEL: Record<CriterionState, TranslationKey> = {
  passing: "stories.tests.state.passing",
  failing: "stories.tests.state.failing",
  unproven: "stories.tests.state.unproven",
  uncovered: "stories.tests.state.uncovered",
};

export const STATE_TONE: Record<CriterionState, ChipTone> = {
  passing: "ok",
  failing: "bad",
  unproven: "warn",
  uncovered: "neutral",
};

export const RUNNER_LABEL: Record<RunnerKind, string> = { playwright: "Playwright", vitest: "Vitest", jest: "Jest" };

/** The first line of a criterion: what a heading has room for. */
export function headline(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line !== "") ?? ""
  );
}

export interface CriterionGroup {
  criterion: CriterionCoverage;
  cases: StoryTestCase[];
}

/** The cases under the criterion each belongs to now, and the ones whose criterion is gone. */
export function groupByCriterion(view: Pick<StoryCases, "cases" | "criteria">): { groups: CriterionGroup[]; orphans: StoryTestCase[] } {
  const groups = view.criteria.map((criterion) => ({ criterion, cases: view.cases.filter((c) => c.criterion === criterion.index) }));
  return { groups, orphans: view.cases.filter((c) => c.criterion === null) };
}

/** A story's coverage as the parts of one sentence, worst news first; the parts that count nothing
 *  are left out. Empty for a story with no criteria. */
export function coverageParts(summary: CoverageSummary): { state: CriterionState; count: number }[] {
  const order: CriterionState[] = ["failing", "uncovered", "unproven", "passing"];
  return order.map((state) => ({ state, count: summary[state] })).filter((part) => part.count > 0);
}

/** What a collapsed card says: how many criteria are proved on this commit out of all, and the
 *  tone of the worst thing true of them. `null` while the story has no case at all — a card with
 *  nothing to say about tests says nothing. */
export function coverageBadge(summary: CoverageSummary | undefined): { passing: number; criteria: number; tone: ChipTone } | null {
  if (!summary || summary.criteria === 0 || summary.cases + summary.proposed === 0) return null;
  const tone: ChipTone = summary.failing > 0 ? "bad" : summary.passing === summary.criteria ? "ok" : summary.passing > 0 || summary.unproven > 0 ? "warn" : "neutral";
  return { passing: summary.passing, criteria: summary.criteria, tone };
}

/** The runners a case of `kind` may run with, most fitting first (`detect::fitting`). */
const FITTING: Record<CaseKind, RunnerKind[]> = { e2e: ["playwright"], unit: ["vitest", "jest"], integration: ["vitest", "jest"], manual: [] };

/** The runner of `repo` a case of `kind` would be written with: the first that fits, in the
 *  package nearest the repository's root. */
export function runnerFor(repo: RepoTests, kind: CaseKind): TestRunner | null {
  for (const wanted of FITTING[kind]) {
    const found = repo.runners.filter((runner) => runner.kind === wanted).sort((a, b) => a.cwd.length - b.cwd.length)[0];
    if (found) return found;
  }
  return null;
}

/** Why «Escribir la prueba» is not offered for a case. */
export type WriteBlock = "manual" | "noRepo" | "noRunner";

export type WriteTarget = { repo: RepoTests; runner: TestRunner } | { blocked: WriteBlock; other: string[] };

/** Where a case's test would be written: the case's own repository when it has one, else the
 *  first of the story's repositories that has a runner for its kind — or why nowhere. */
export function writeTarget(repos: RepoTests[], testCase: Pick<StoryTestCase, "kind" | "projectId">): WriteTarget {
  if (testCase.kind === "manual") return { blocked: "manual", other: [] };
  if (repos.length === 0) return { blocked: "noRepo", other: [] };
  const ordered = [...repos.filter((repo) => repo.projectId === testCase.projectId), ...repos.filter((repo) => repo.projectId !== testCase.projectId)];
  for (const repo of ordered) {
    const runner = runnerFor(repo, testCase.kind);
    if (runner) return { repo, runner };
  }
  return { blocked: "noRunner", other: [...new Set(repos.flatMap((repo) => repo.other))] };
}

/** The mark a case's test file carries so CodeFlow finds it (`detect::marker`). */
export function caseMarker(caseId: string): string {
  return `codeflow:case=${caseId.replace(/[^a-z0-9]/gi, "").slice(0, 8)}`;
}

export interface WritePromptInput {
  storyTitle: string;
  narrative: string;
  /** The criteria of the story as they are now. */
  criteria: string[];
  cases: StoryTestCase[];
  runner: TestRunner;
}

/** The message «Escribir la prueba» sends to the repository's chat: the story, the criterion and
 *  the case — not the repository, which the chat reads by itself — and the rules that make the
 *  result something CodeFlow can find and run. */
export function writeTestPrompt(t: Translate, input: WritePromptInput): string {
  const runner = RUNNER_LABEL[input.runner.kind];
  const where = input.runner.cwd ? t("stories.tests.prompt.inFolder", { folder: input.runner.cwd }) : "";
  const lines: string[] = [t(input.cases.length === 1 ? "stories.tests.prompt.introOne" : "stories.tests.prompt.introMany", { runner, where, n: input.cases.length }), ""];
  lines.push(`${t("stories.tests.prompt.story")}: ${input.storyTitle.trim()}`);
  if (input.narrative.trim()) lines.push(input.narrative.trim());
  input.cases.forEach((testCase, i) => {
    const criterion = testCase.criterion !== null ? (input.criteria[testCase.criterion] ?? testCase.criterionText) : testCase.criterionText;
    lines.push("", `${t("stories.tests.prompt.case")} ${i + 1}: ${testCase.title.trim()} (${t(KIND_LABEL[testCase.kind])})`);
    lines.push(`${t("stories.tests.prompt.criterion")}:`, criterion.trim());
    if (testCase.steps.trim()) lines.push(`${t("stories.tests.prompt.steps")}:`, testCase.steps.trim());
    lines.push(`${t("stories.tests.prompt.marker")}: ${caseMarker(testCase.id)}`);
  });
  lines.push("", t("stories.tests.prompt.rules", { runner }));
  return lines.join("\n");
}

export interface DefectInput {
  storyTitle: string;
  narrative: string;
  /** What the board calls the story, and its page there; empty while it is not published. */
  storyKey: string;
  storyUrl: string;
  /** The criterion as it reads now. */
  criterion: string;
  testCase: StoryTestCase;
  repoName: string;
  /** When it failed, already written for a person. */
  when: string;
}

/** How much of a runner's output a defect carries: its end, where the failure is. */
const DEFECT_OUTPUT = 3000;

/** The title and the text of the defect reported from a failed case: the story, the criterion,
 *  the case's steps, what failed and on which commit. Plain text, so every board shows it as it is. */
export function defectDraft(t: Translate, input: DefectInput): { title: string; body: string } {
  const { testCase } = input;
  const story = [input.storyTitle.trim(), input.storyKey.trim()].filter(Boolean).join(" · ");
  const lines: string[] = [`${t("stories.tests.defect.story")}: ${story}`];
  if (input.storyUrl.trim()) lines.push(input.storyUrl.trim());
  if (input.narrative.trim()) lines.push(input.narrative.trim());
  lines.push("", `${t("stories.tests.defect.criterion")}:`, input.criterion.trim());
  lines.push("", `${t("stories.tests.defect.case")} (${t(KIND_LABEL[testCase.kind])}): ${testCase.title.trim()}`);
  if (testCase.steps.trim()) lines.push(testCase.steps.trim());
  const how = testCase.resultBy === "person" ? t("stories.tests.defect.byPerson") : t("stories.tests.defect.byRunner", { command: testCase.resultCommand });
  lines.push("", `${t("stories.tests.defect.result")}: ${how}${input.when ? ` · ${input.when}` : ""}`);
  if (testCase.resultSha) {
    const where = [testCase.resultSha.slice(0, 8), testCase.resultBranch, input.repoName].filter(Boolean).join(" · ");
    lines.push(`${t("stories.tests.defect.commit")}: ${where}${testCase.resultDirty ? ` (${t("stories.tests.dirty")})` : ""}`);
  }
  if (testCase.testPath) lines.push(`${t("stories.tests.defect.file")}: ${testCase.testPath}`);
  if (testCase.resultNote.trim()) lines.push("", `${t("stories.tests.defect.note")}:`, testCase.resultNote.trim());
  const output = testCase.resultOutput.trim();
  if (output) lines.push("", `${t("stories.tests.defect.output")}:`, output.length > DEFECT_OUTPUT ? `…${output.slice(-DEFECT_OUTPUT)}` : output);
  return { title: t("stories.tests.defect.title", { case: testCase.title.trim() }), body: lines.join("\n") };
}

/** The value a board's create call takes for one of its types: the name on Azure, which
 *  addresses a type by what its form shows, and the id everywhere else (`StoryTargetPanel`). */
export function defectTypeValue(type: { name: string; reference_name: string }, provider: string): string {
  return provider === "" || provider === "azure" ? type.name : type.reference_name;
}

/** The type a defect is reported as: the board's own word for a bug when it has one, else the
 *  type the stories publish as. Sub-task types cannot stand alone and are never picked. */
export function pickDefectType(types: { name: string; reference_name: string; subtask?: boolean }[], provider: string, fallback: string): string {
  const fold = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const bug = types.filter((type) => !type.subtask).find((type) => /\b(bugs?|defects?|defectos?|error|errores|incidentes?|fallos?)\b/.test(fold(type.name)));
  return bug ? defectTypeValue(bug, provider) : fallback;
}
