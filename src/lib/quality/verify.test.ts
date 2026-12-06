import { describe, expect, it } from "vitest";
import { QUALITY_SOURCES, type QualityRunView, type QualitySource, type QualityStatus } from "../../types/quality";
import { EXPECTED } from "./model";
import { HOME, MANUAL, VERIFY_ORDER, manualPending, pendingCount, planVerify, reviewRanTests, type VerifyFacts } from "./verify";

const run = (source: QualitySource, status: QualityStatus = "passed", flags: Partial<QualityRunView> = {}): QualityRunView => ({
  id: source,
  workspaceId: "w1",
  projectId: "p1",
  source,
  subject: "",
  branch: "main",
  sha: "abc",
  status,
  counts: { blocker: 0, high: 0, medium: 0, low: 0, info: 0 },
  summary: "",
  createdAt: "2026-12-05T10:00:00Z",
  stale: false,
  elsewhere: false,
  ...flags,
});

/** A repository with everything set up and nothing running. */
const ready: VerifyFacts = { hdp: "ready", testCommand: "npm test", reviewerInstalled: true, reviewerBusy: false, depsBusy: false };

const sources = (steps: { source: QualitySource }[]) => steps.map((step) => step.source);

describe("what «Verificar todo» runs", () => {
  it("covers every expected check and no other", () => {
    expect([...VERIFY_ORDER].sort()).toEqual([...EXPECTED].sort());
    // Every source is either started by the button or listed as the person's to run.
    expect([...VERIFY_ORDER, ...MANUAL].sort()).toEqual([...QUALITY_SOURCES].sort());
    for (const source of QUALITY_SOURCES) expect(HOME, source).toHaveProperty(source);
  });

  it("starts every expected check on a commit nothing ran on, the cheapest first", () => {
    const plan = planVerify([], "missing", ready);
    expect(sources(plan)).toEqual(["secrets", "docs", "hdp", "deps", "reviewer", "tests"]);
    expect(plan.every((step) => step.skip === null)).toBe(true);
  });

  it("does not run the tests twice when the review is in the same press", () => {
    // The review runs them: their step waits behind it.
    const both = planVerify([], "missing", ready);
    expect(both[both.length - 1]).toMatchObject({ source: "tests", within: "reviewer" });
    // Alone, or with a review that will not start, they run by themselves and in their place.
    const alone = planVerify([run("reviewer")], "missing", ready);
    expect(sources(alone)).toEqual(["secrets", "docs", "hdp", "tests", "deps"]);
    expect(alone.find((step) => step.source === "tests")?.within).toBeUndefined();
    const noSonar = planVerify([], "missing", { ...ready, reviewerInstalled: false });
    expect(sources(noSonar)).toEqual(["secrets", "docs", "hdp", "tests", "deps", "reviewer"]);
    expect(noSonar.find((step) => step.source === "tests")?.within).toBeUndefined();
    expect(planVerify([], { only: "tests" }, ready)).toEqual([{ source: "tests", lane: "local", skip: null }]);
    // A review answers for the tests only when it read a report with tests in it.
    expect(reviewRanTests({ files: 2, total: 40 })).toBe(true);
    expect(reviewRanTests({ files: 0, total: 40 })).toBe(false);
    expect(reviewRanTests({ files: 1, total: 0 })).toBe(false);
    expect(reviewRanTests(null)).toBe(false);
  });

  it("leaves out what already ran on this commit, whether it passed or not", () => {
    const runs = [run("secrets"), run("tests", "failed"), run("deps", "error")];
    expect(sources(planVerify(runs, "missing", ready))).toEqual(["docs", "hdp", "reviewer"]);
    expect(pendingCount(runs)).toBe(3);
  });

  it("runs again what only ran on an older commit or on another branch", () => {
    const runs = [run("secrets", "passed", { stale: true }), run("hdp", "passed", { elsewhere: true }), run("tests"), run("deps"), run("reviewer"), run("docs")];
    expect(sources(planVerify(runs, "missing", ready))).toEqual(["secrets", "hdp"]);
  });

  it("starts nothing when every expected check ran on this commit, and all of them when asked to", () => {
    const runs = EXPECTED.map((source) => run(source));
    expect(planVerify(runs, "missing", ready)).toEqual([]);
    expect(pendingCount(runs)).toBe(0);
    expect(sources(planVerify(runs, "all", ready)).sort()).toEqual([...VERIFY_ORDER].sort());
  });

  it("runs one check alone when a row asks for it, and never one that is the person's to run", () => {
    expect(sources(planVerify(EXPECTED.map((source) => run(source)), { only: "tests" }, ready))).toEqual(["tests"]);
    expect(planVerify([], { only: "api_tests" }, ready)).toEqual([]);
    expect(planVerify([], { only: "design_diff" }, ready)).toEqual([]);
  });

  it("keeps the dependency report off the lane of what builds the repository", () => {
    const lanes = Object.fromEntries(planVerify([], "all", ready).map((step) => [step.source, step.lane]));
    expect(lanes).toEqual({ secrets: "local", docs: "local", hdp: "local", tests: "local", reviewer: "local", deps: "network" });
  });
});

describe("a check that is not set up", () => {
  const skips = (facts: Partial<VerifyFacts>) => Object.fromEntries(planVerify([], "all", { ...ready, ...facts }).map((step) => [step.source, step.skip]));

  it("stays in the plan, with why it is not started", () => {
    expect(skips({ hdp: "off" }).hdp).toBe("hdpOff");
    expect(skips({ hdp: "unapproved" }).hdp).toBe("hdpUnapproved");
    expect(skips({ testCommand: "  " }).tests).toBe("noTestCommand");
    expect(skips({ reviewerInstalled: false }).reviewer).toBe("reviewerNotInstalled");
  });

  it("says SonarQube is missing before saying a review is running", () => {
    expect(skips({ reviewerInstalled: false, reviewerBusy: true }).reviewer).toBe("reviewerNotInstalled");
    expect(skips({ reviewerBusy: true }).reviewer).toBe("reviewerBusy");
    expect(skips({ depsBusy: true }).deps).toBe("depsBusy");
  });

  it("does not hold back the others", () => {
    expect(skips({ hdp: "off", testCommand: "", reviewerInstalled: false })).toEqual({
      secrets: null,
      docs: null,
      hdp: "hdpOff",
      tests: "noTestCommand",
      deps: null,
      reviewer: "reviewerNotInstalled",
    });
  });
});

describe("the checks a person runs", () => {
  it("are listed until they have run once on the repository", () => {
    expect(manualPending([])).toEqual([...MANUAL]);
    expect(manualPending([run("api_tests", "failed", { stale: true }), run("contract")])).toEqual(MANUAL.filter((source) => source !== "api_tests" && source !== "contract"));
  });
});
