import { describe, expect, it } from "vitest";
import { changedFileMatcher } from "./TurnSources";

describe("changedFileMatcher", () => {
  const parts = [{ repoPath: "/work/app/", checkpointId: "c1", paths: ["src/List.tsx", "src/list.css"] }];

  it("recognises a changed file however the trace names it", () => {
    const changed = changedFileMatcher(parts)!;
    expect(changed("/work/app/src/List.tsx")).toBe(true);
    expect(changed("src/list.css")).toBe(true);
    expect(changed("./src/List.tsx")).toBe(true);
  });

  it("leaves a file that was only read", () => {
    const changed = changedFileMatcher(parts)!;
    expect(changed("/work/app/src/Filters.tsx")).toBe(false);
    // Same name, other folder: not the changed one.
    expect(changed("/work/app/lib/List.tsx")).toBe(false);
  });

  it("has nothing to leave out without a changes card", () => {
    expect(changedFileMatcher(undefined)).toBeUndefined();
    expect(changedFileMatcher([])).toBeUndefined();
  });
});
