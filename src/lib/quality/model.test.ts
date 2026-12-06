import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { QUALITY_SEVERITIES, QUALITY_SOURCES, type QualityRunView, type QualitySource, type QualityStatus } from "../../types/quality";
import { EXPECTED, SOURCE_HINT, SOURCE_ICON, SOURCE_LABEL, countsShown, filterFindings, missing, verdictOf, worst } from "./model";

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

describe("what «Calidad» knows of the sources", () => {
  it("names every source the backend has, in its order", () => {
    const rust = readFileSync("src-tauri/src/quality/model.rs", "utf8");
    const consts = Object.fromEntries([...rust.matchAll(/pub const ([A-Z_]+): &str = "([a-z_]+)";/g)].map((m) => [m[1], m[2]]));
    const all = /pub const ALL: \[&str; \d+\] = \[([^\]]+)\]/.exec(rust)![1].split(",").map((name) => consts[name.trim()]);
    expect([...QUALITY_SOURCES]).toEqual(all);
    for (const source of QUALITY_SOURCES) {
      expect(SOURCE_LABEL[source], source).toBeTruthy();
      expect(SOURCE_ICON[source], source).toBeTruthy();
      expect(SOURCE_HINT[source], source).toBeTruthy();
    }
    const severities = [...rust.matchAll(/Severity::[A-Za-z]+ => "([a-z]+)"/g)].map((m) => m[1]);
    expect([...QUALITY_SEVERITIES]).toEqual(severities.slice(0, QUALITY_SEVERITIES.length));
  });
});

describe("a repository's standing on a commit", () => {
  const all = EXPECTED.map((source) => run(source));

  it("passes only when every expected source ran on this commit and none failed", () => {
    expect(verdictOf(all)).toBe("passed");
    expect(verdictOf(all.slice(1))).toBe("unverified");
    expect(verdictOf([])).toBe("unverified");
    expect(missing(all.slice(1))).toEqual([EXPECTED[0]]);
  });

  it("fails on a run about this commit, and an error is not a pass", () => {
    expect(verdictOf([...all.slice(1), run(EXPECTED[0], "failed")])).toBe("failed");
    expect(verdictOf([...all.slice(1), run(EXPECTED[0], "error")])).toBe("error");
    expect(verdictOf([...all, run("pr_review", "failed")])).toBe("failed");
  });

  it("takes nothing from a run on an older commit or another branch", () => {
    // A failure there is not this commit's failure; a pass there does not verify this commit.
    expect(verdictOf([...all.slice(1), run(EXPECTED[0], "failed", { stale: true })])).toBe("unverified");
    expect(verdictOf([...all.slice(1), run(EXPECTED[0], "passed", { elsewhere: true })])).toBe("unverified");
    expect(missing([run("tests", "passed", { stale: true })])).toEqual(EXPECTED);
  });
});

describe("what a run found", () => {
  it("is counted worst first", () => {
    const counts = { blocker: 0, high: 2, medium: 0, low: 5, info: 1 };
    expect(worst(counts)).toBe("high");
    expect(countsShown(counts)).toEqual([
      { severity: "high", count: 2 },
      { severity: "low", count: 5 },
      { severity: "info", count: 1 },
    ]);
    expect(worst({ blocker: 0, high: 0, medium: 0, low: 0, info: 0 })).toBeNull();
  });

  it("is narrowed by severity and by words, accents apart", () => {
    const finding = (severity: (typeof QUALITY_SEVERITIES)[number], title: string, path = "", rule = "") => ({ severity, title, path, rule, line: null, detail: "", fix: "" });
    const found = [finding("high", "Inyección SQL", "src/db.ts", "S3649"), finding("low", "Nombre poco claro", "src/ui.tsx"), finding("high", "Contraste bajo", "Inicio")];
    expect(filterFindings(found, new Set(), "")).toHaveLength(3);
    expect(filterFindings(found, new Set(["high"]), "")).toHaveLength(2);
    expect(filterFindings(found, new Set(), "inyeccion db").map((f) => f.title)).toEqual(["Inyección SQL"]);
    expect(filterFindings(found, new Set(["low"]), "s3649")).toHaveLength(0);
  });
});
