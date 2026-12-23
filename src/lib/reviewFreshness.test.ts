import { describe, expect, it } from "vitest";
import { reviewedHead, reviewFreshness, sameCommit } from "./reviewFreshness";

const A = "a1b2c3d4e5f60718293a4b5c6d7e8f9001122334";
const B = "ffb2c3d4e5f60718293a4b5c6d7e8f9001122334";

describe("reviewFreshness", () => {
  it("compares the reviewed commit with the host's", () => {
    expect(reviewFreshness({ reviewed: A, head: A, failed: false })).toBe("current");
    expect(reviewFreshness({ reviewed: A, head: B, failed: false })).toBe("stale");
  });

  it("takes an abbreviated head as the same commit", () => {
    expect(reviewFreshness({ reviewed: A, head: A.slice(0, 12), failed: false })).toBe("current");
    expect(sameCommit(A, "a1b2")).toBe(false);
  });

  it("never says up to date when the host could not be read", () => {
    expect(reviewFreshness({ reviewed: A, head: A, failed: true })).toBe("unknown");
    expect(reviewFreshness({ reviewed: A, head: null, failed: true })).toBe("unknown");
    expect(reviewFreshness({ reviewed: A, head: B, failed: true })).toBe("stale");
  });

  it("says nothing without two commits to compare", () => {
    expect(reviewFreshness({ reviewed: null, head: A, failed: true })).toBeNull();
    expect(reviewFreshness({ reviewed: A, head: null, failed: false })).toBeNull();
  });

  it("reads the commit of a review from a clone, or from a link", () => {
    expect(reviewedHead({ head_sha: A })).toBe(A);
    expect(reviewedHead({ head_sha: "", host_head_sha: B })).toBe(B);
    expect(reviewedHead({ head_sha: "" })).toBeNull();
    expect(reviewedHead(null)).toBeNull();
  });
});
