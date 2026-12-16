import { describe, expect, it } from "vitest";
import type { BranchInfo } from "../types/domain";
import { prBranchChoices } from "./prBranches";

const branch = (name: string, is_remote: boolean, is_head = false): BranchInfo => ({
  name,
  is_head,
  is_remote,
  upstream: null,
  ahead: 0,
  behind: 0,
  target: null,
  tip_time: null,
  is_locked: false,
  locked_by_rule: false,
});

describe("prBranchChoices", () => {
  it("offers local branches and origin's, once each, by their name on the host", () => {
    const choices = prBranchChoices([
      branch("feature/login", false, true),
      branch("main", false),
      branch("origin/HEAD", true),
      branch("origin/main", true),
      branch("origin/develop", true),
      branch("upstream/release", true),
    ]);
    expect(choices).toEqual([
      { name: "feature/login", local: true, remote: false },
      { name: "main", local: true, remote: true },
      { name: "develop", local: false, remote: true },
    ]);
  });

  it("is empty with no branches", () => {
    expect(prBranchChoices([])).toEqual([]);
  });
});
