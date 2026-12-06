/**
 * «Verificar todo» — which of a repository's checks one press starts, in what order, and what it
 * says about the ones it will not start.
 *
 * Only the expected checks (`EXPECTED`) are its to run: each has a command that needs nothing
 * from the person once pressed. The others — a collection of the API client, a design compared
 * with a page, an image scan — need something chosen first (which collection, which address,
 * which image), so they are listed as the person's to run, with the way to where they start.
 *
 * Pure, so what a press does is tested without a window: the facts about the repository are
 * gathered by the caller (`verifyStore`) and handed in.
 */
import type { TranslationKey } from "../i18n/translations";
import type { QualityRunView, QualitySource } from "../../types/quality";
import { EXPECTED, current } from "./model";

/** What a press runs: the expected checks with nothing to say about the commit in view, every
 *  expected check again, or one of them alone (a row's own «Correr ahora»). */
export type VerifyAsk = "missing" | "all" | { only: QualitySource };

/** What is known about the repository when the button is pressed. */
export interface VerifyFacts {
  /** Its standards checks: switched on and its profile approved by a person, switched off, or
   *  on with a profile nobody approved yet. */
  hdp: "ready" | "off" | "unapproved";
  /** The test command the review runs — detected, or written by the person. Empty when none. */
  testCommand: string;
  /** SonarQube is downloaded: without it there is no review to run. */
  reviewerInstalled: boolean;
  /** A review is running, here or on another repository — the backend runs one at a time. */
  reviewerBusy: boolean;
  /** The dependency report is being made for this repository right now. */
  depsBusy: boolean;
}

/** Why a check is not started. The first four are «not set up», said in the check's row with the
 *  way to set it up; the last two are «already running», and pass by themselves. */
export type SkipReason = "hdpOff" | "hdpUnapproved" | "noTestCommand" | "reviewerNotInstalled" | "reviewerBusy" | "depsBusy";

/**
 * Checks of one lane run one after another; the two lanes run side by side. Everything that
 * builds or runs the repository's code shares its folder, and two builds there at once break each
 * other — the dependency report only reads manifests and asks the network, so it need not wait.
 */
export type VerifyLane = "local" | "network";

export interface VerifyStep {
  source: QualitySource;
  lane: VerifyLane;
  /** `null`: it is started. Otherwise why not. */
  skip: SkipReason | null;
  /** The check that runs this one as part of itself, when that one is in the same press: the
   *  review runs the repository's tests. This step then waits for it, and is only run by itself
   *  when the other left no result for it. */
  within?: QualitySource;
}

/**
 * The order of a press, cheapest first so what is wrong shows early: the secret scan is instant,
 * the documents are read against the files in about a second, the standards checks are lint and
 * types, then the tests, and last the review — a build, the tests under coverage, and SonarQube.
 *
 * When a press runs both the tests and the review, the tests are not run twice: the review's own
 * stage is the same command, and its result is kept as the check «Pruebas» too. The tests' step
 * moves behind the review (`within`) and is only run by itself if the review read no test report.
 */
export const VERIFY_ORDER: readonly QualitySource[] = ["secrets", "docs", "hdp", "tests", "deps", "reviewer"];

const LANE: Partial<Record<QualitySource, VerifyLane>> = { deps: "network" };

function skipOf(source: QualitySource, facts: VerifyFacts): SkipReason | null {
  if (source === "hdp") return facts.hdp === "off" ? "hdpOff" : facts.hdp === "unapproved" ? "hdpUnapproved" : null;
  if (source === "tests") return facts.testCommand.trim() ? null : "noTestCommand";
  if (source === "reviewer") return !facts.reviewerInstalled ? "reviewerNotInstalled" : facts.reviewerBusy ? "reviewerBusy" : null;
  if (source === "deps") return facts.depsBusy ? "depsBusy" : null;
  return null;
}

/**
 * The steps of a press. `missing` leaves out what already ran on the commit in view — a run on an
 * older commit or on another branch says nothing about this one, so it is run again. A check that
 * is not set up stays in the plan as skipped: its row says so instead of the press failing.
 */
export function planVerify(runs: readonly QualityRunView[], ask: VerifyAsk, facts: VerifyFacts): VerifyStep[] {
  const wanted = (source: QualitySource): boolean => {
    if (!EXPECTED.includes(source)) return false;
    if (ask === "all") return true;
    if (ask === "missing") return !runs.some((run) => run.source === source && current(run));
    return ask.only === source;
  };
  const steps: VerifyStep[] = VERIFY_ORDER.filter(wanted).map((source) => ({ source, lane: LANE[source] ?? "local", skip: skipOf(source, facts) }));
  const tests = steps.find((step) => step.source === "tests");
  const review = steps.find((step) => step.source === "reviewer");
  if (!tests || !review || tests.skip || review.skip) return steps;
  return [...steps.filter((step) => step !== tests), { ...tests, within: "reviewer" }];
}

/** Whether a review's report answers for the tests: it read at least one report file with a test
 *  in it. Otherwise its numbers came from nowhere, and the tests are still to be run. */
export function reviewRanTests(tests: { files: number; total: number } | null | undefined): boolean {
  return !!tests && tests.files > 0 && tests.total > 0;
}

/** How many checks a press of «Verificar todo» would start now — what the button says it will do. */
export function pendingCount(runs: readonly QualityRunView[]): number {
  return EXPECTED.filter((source) => !runs.some((run) => run.source === source && current(run))).length;
}

/**
 * The checks only a person can start, in the order they are listed. Each needs a choice no button
 * here can make: a collection and an environment, a contract's two versions, a screen and the
 * address of the page built from it, a design, an image, a pull request, a team at work — and a
 * story's manual test cases, which are a person's judgement by definition.
 */
export const MANUAL: readonly QualitySource[] = ["api_tests", "contract", "design_diff", "design", "images", "pr_review", "agents", "manual_tests"];

/** The manual checks that never ran on this repository — listed as the person's to run. */
export function manualPending(runs: readonly QualityRunView[]): QualitySource[] {
  return MANUAL.filter((source) => !runs.some((run) => run.source === source));
}

/** Where a check's own screen is: what its row leads to, and where a manual one is started. */
export type Home = "review" | "deps" | "editorTests" | "changes" | "hdp" | "api" | "containers" | "design" | "agents" | "stories";

/** `null` where there is no one place: a pull request's review is read on its pull request. */
export const HOME: Record<QualitySource, Home | null> = {
  hdp: "hdp",
  reviewer: "review",
  tests: "editorTests",
  manual_tests: "stories",
  api_tests: "api",
  deps: "deps",
  secrets: "changes",
  // Its findings open the document itself, at the line: there is no screen of its own.
  docs: null,
  images: "containers",
  pr_review: null,
  agents: "agents",
  design: "design",
  design_diff: "design",
  contract: "api",
};

export const HOME_LABEL: Record<Home, TranslationKey> = {
  review: "quality.home.review",
  deps: "quality.home.deps",
  editorTests: "quality.home.editorTests",
  changes: "quality.home.changes",
  hdp: "quality.home.hdp",
  api: "quality.home.api",
  containers: "quality.home.containers",
  design: "quality.home.design",
  agents: "quality.home.agents",
  stories: "quality.home.stories",
};

export const SKIP_LABEL: Record<SkipReason, TranslationKey> = {
  hdpOff: "quality.skip.hdpOff",
  hdpUnapproved: "quality.skip.hdpUnapproved",
  noTestCommand: "quality.skip.noTestCommand",
  reviewerNotInstalled: "quality.skip.reviewerNotInstalled",
  reviewerBusy: "quality.skip.reviewerBusy",
  depsBusy: "quality.skip.depsBusy",
};

/** Where a skipped check is set up; `null` for the ones that are only waiting on a run in progress. */
export type SkipFix = "hdpSettings" | "reviewConfig" | "reviewerSettings";

export const SKIP_FIX: Record<SkipReason, SkipFix | null> = {
  hdpOff: "hdpSettings",
  hdpUnapproved: "hdpSettings",
  noTestCommand: "reviewConfig",
  reviewerNotInstalled: "reviewerSettings",
  reviewerBusy: null,
  depsBusy: null,
};
