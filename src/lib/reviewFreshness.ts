/**
 * Whether the review on screen read the pull request as it is now.
 *
 * Teammates keep pushing after a review, and a review says nothing about commits it never saw. Two
 * commits answer it, neither at any AI cost: the one the run recorded and the one the host shows.
 */

/** `null` when there is nothing to compare: the run recorded no commit, or the host names none. */
export type Freshness = "current" | "stale" | "unknown" | null;

/** The commit a saved run reviewed: its clone's head, or the host's for a review from a link. */
export function reviewedHead(meta: Record<string, unknown> | null | undefined): string | null {
  for (const sha of [meta?.head_sha, meta?.host_head_sha]) {
    if (typeof sha === "string" && sha) return sha;
  }
  return null;
}

/** The same commit, even when one side is abbreviated (Bitbucket gives the first twelve characters). */
export function sameCommit(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 7 && long.toLowerCase().startsWith(short.toLowerCase());
}

export function reviewFreshness(state: {
  reviewed: string | null;
  /** The PR's head as last read from its host. */
  head: string | null | undefined;
  /** The last read of the host failed, so `head` (if any) may be old. */
  failed: boolean;
}): Freshness {
  if (!state.reviewed) return null;
  // A difference already seen stays true whatever a later read did.
  if (state.head && !sameCommit(state.reviewed, state.head)) return "stale";
  if (state.failed) return "unknown";
  return state.head ? "current" : null;
}
