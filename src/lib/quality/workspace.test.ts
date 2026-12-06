import { describe, expect, it } from "vitest";
import { looseSubject, repos, troubled } from "./workspace";
import type { PipelineRun, Project } from "../../types/domain";
import type { QualityProjectOverview, QualityRunView } from "../../types/quality";

const project = (id: string) => ({ id, name: id, color: "#123" }) as Project;
const run = (over: Partial<QualityRunView>): QualityRunView => ({
  id: "r",
  workspaceId: "w1",
  projectId: "p1",
  source: "tests",
  subject: "",
  branch: "main",
  sha: "abc",
  status: "passed",
  counts: { blocker: 0, high: 0, medium: 0, low: 0, info: 0 },
  summary: "",
  createdAt: "2026-12-05 10:00:00",
  stale: false,
  elsewhere: false,
  ...over,
});

describe("the workspace's repositories", () => {
  it("puts what is wrong first, then what was opened last", () => {
    const quality: QualityProjectOverview[] = [
      { projectId: "bad", branch: "main", sha: "abc", runs: [run({ status: "failed", counts: { blocker: 1, high: 2, medium: 4, low: 0, info: 0 } })] },
      { projectId: "old", branch: "main", sha: "abc", runs: [run({ status: "failed", stale: true, counts: { blocker: 3, high: 0, medium: 0, low: 0, info: 0 } })] },
    ];
    const rows = repos([project("quiet"), project("recent"), project("old"), project("bad")], quality, { recent: [{ status: "success" } as PipelineRun] }, { recent: 50, quiet: 10 });
    expect(rows.map((row) => row.project.id)).toEqual(["bad", "recent", "quiet", "old"]);
    const [bad, recent, quiet, old] = rows;
    expect([bad.verdict, bad.blocking, troubled(bad)]).toEqual(["failed", 3, true]);
    // A failure on a commit that is no longer the tip proves nothing about this one.
    expect([old.verdict, old.blocking, troubled(old)]).toEqual(["unverified", 0, false]);
    expect(quiet.verdict).toBeNull();
    expect(recent.pipeline?.status).toBe("success");
  });

  it("calls a repository whose pipeline failed one to look at", () => {
    const [row] = repos([project("p")], [], { p: [{ status: "failed" } as PipelineRun] }, {});
    expect(troubled(row)).toBe(true);
  });
});

it("names a loose check by what it was about", () => {
  expect(looseSubject("api_collection:Orders: v2")).toBe("Orders: v2");
  expect(looseSubject("")).toBe("");
});
