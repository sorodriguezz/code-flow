import type { BranchInfo } from "../types/domain";

/** One branch a pull request can name, by the name it has on the host. */
export interface PrBranchChoice {
  name: string;
  /** There is a local branch by this name. */
  local: boolean;
  /** `origin` has a branch by this name. */
  remote: boolean;
}

/** The remote a pull request is opened on, and the one the backend reads a PR's branches from. */
const PR_REMOTE = "origin/";

/**
 * Every branch a pull request can go from or into: the local ones and those `origin` has, once
 * each. A pull request names branches as the host knows them, so `origin/develop` is offered as
 * `develop`, and a name that is both local and on `origin` is one choice. Local branches keep the
 * backend's order (HEAD first); the ones that are only on `origin` follow, in its order too.
 */
export function prBranchChoices(branches: BranchInfo[]): PrBranchChoice[] {
  const byName = new Map<string, PrBranchChoice>();
  for (const b of branches) {
    if (b.is_remote) continue;
    byName.set(b.name, { name: b.name, local: true, remote: false });
  }
  for (const b of branches) {
    if (!b.is_remote || !b.name.startsWith(PR_REMOTE)) continue;
    const name = b.name.slice(PR_REMOTE.length);
    if (!name || name === "HEAD") continue;
    const known = byName.get(name);
    if (known) known.remote = true;
    else byName.set(name, { name, local: false, remote: true });
  }
  return [...byName.values()];
}
