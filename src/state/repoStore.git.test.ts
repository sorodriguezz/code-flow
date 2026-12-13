import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The git flows in `repoStore` that stop to ask, or that must not lose anything when they fail:
 * the commit that keeps its message, the identity form, the auto-fetch that reports once, the pull
 * that diverged, the push that was rejected, the publish with no remote, and the branch delete
 * that counts what it loses.
 *
 * `invoke` is scripted per command; anything a test does not script answers `null`, which is what
 * the refreshes that run after every action need to get through quietly.
 */

type Handler = (args: Record<string, unknown>) => unknown;
let handlers: Record<string, Handler> = {};
let calls: { name: string; args: Record<string, unknown> }[] = [];

const EMPTY_STATUS = {
  staged: [],
  unstaged: [],
  untracked: [],
  conflicted: [],
  current_branch: "main",
  is_detached: false,
  head_oid: "abc",
};

/** What the refreshes read, so a successful action can reload without a scripted answer each. */
const DEFAULTS: Record<string, Handler> = {
  get_status: () => EMPTY_STATUS,
  get_working_diff: () => [],
  get_staged_diff: () => [],
  list_branches: () => [],
  list_commits_page: () => ({ commits: [], has_more: false }),
  list_unpushed_commits: () => [],
  list_stashes: () => [],
  list_remotes: () => [],
  get_operation_state: () => ({ kind: null, sequenced: false, conflicts: [], message: null }),
};

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (name: string, args: Record<string, unknown> = {}) => {
    calls.push({ name, args });
    const handler = handlers[name] ?? DEFAULTS[name];
    return handler ? handler(args) : null;
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));

const { useRepoStore } = await import("./repoStore");
const { useToastStore } = await import("./toastStore");
const { useNotificationStore } = await import("./notificationStore");
const { useConfirmStore } = await import("./confirmStore");
const { usePromptStore } = await import("./promptStore");
const { useGitDialogStore } = await import("./gitDialogStore");

/** Waits for a dialog to be asked for — the store awaits it mid-action. */
async function until<T>(read: () => T | null | undefined): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("the question was never asked");
}

const called = (name: string) => calls.filter((c) => c.name === name);
const errorToasts = () => useToastStore.getState().toasts.filter((t) => t.type === "error");

beforeEach(() => {
  handlers = {};
  calls = [];
  useToastStore.setState({ toasts: [] });
  useConfirmStore.setState({ request: null });
  usePromptStore.setState({ request: null });
  useGitDialogStore.setState({ pullChoice: null, identity: null });
  useRepoStore.setState({
    repoPath: "/repo",
    busy: false,
    remoteOp: null,
    status: EMPTY_STATUS,
    branches: [
      {
        name: "main",
        is_head: true,
        is_remote: false,
        upstream: "origin/main",
        ahead: 1,
        behind: 1,
        target: "abc",
        tip_time: 0,
        is_locked: false,
        locked_by_rule: false,
      },
    ],
    remotes: [{ name: "origin", url: "https://example.com/o/r.git" }],
  });
});

describe("commit", () => {
  it("reports a failure instead of pretending it committed, so the message survives", async () => {
    handlers.commit = () => {
      throw "pre-commit hook failed";
    };
    const committed = await useRepoStore.getState().commitChanges("my careful message");
    expect(committed).toBe(false);
    expect(errorToasts()).toHaveLength(1);
    expect(useRepoStore.getState().busy).toBe(false);
  });

  it("reports success", async () => {
    handlers.commit = () => "newoid";
    expect(await useRepoStore.getState().commitChanges("msg")).toBe(true);
  });

  it("asks for a name and email when git has none, and retries with the same message", async () => {
    let attempts = 0;
    handlers.commit = () => {
      attempts += 1;
      if (attempts === 1) throw "IDENTITY_MISSING: config value 'user.name' was not found";
      return "newoid";
    };
    const pending = useRepoStore.getState().commitChanges("keep me");
    const request = await until(() => useGitDialogStore.getState().identity);
    request.resolve(true);
    expect(await pending).toBe(true);
    expect(called("commit").map((c) => c.args.message)).toEqual(["keep me", "keep me"]);
    expect(errorToasts()).toHaveLength(0);
  });

  it("does not retry when the form is dismissed, and does not claim a commit", async () => {
    handlers.commit = () => {
      throw "IDENTITY_MISSING: config value 'user.name' was not found";
    };
    const pending = useRepoStore.getState().commitChanges("keep me");
    (await until(() => useGitDialogStore.getState().identity)).resolve(false);
    expect(await pending).toBe(false);
    expect(called("commit")).toHaveLength(1);
  });
});

describe("auto-fetch", () => {
  const rows = () => useNotificationStore.getState().items;
  beforeEach(() => useNotificationStore.setState({ items: [] }));

  it("reports an offline failure once, without a toast, then stays quiet until a fetch works", async () => {
    let online = false;
    handlers.git_fetch = () => {
      if (!online) throw "GIT_REMOTE: network\ngit fetch failed: Could not resolve host: example.com";
      return null;
    };
    const fetch = useRepoStore.getState().fetch;
    await fetch({ auto: true });
    await fetch({ auto: true });
    await fetch({ auto: true });
    expect(errorToasts()).toHaveLength(0);
    expect(rows().map((n) => [n.status, n.key])).toEqual([["warning", "fetchFailing:/repo"]]);

    // A fetch the user asked for always answers, with a toast — and a record, not a second card.
    await fetch();
    expect(errorToasts()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ status: "error", titleKey: "notifications.gitFetchFailed" });

    // Back online: the next failure is news again, regrouped with the first.
    online = true;
    await fetch({ auto: true });
    online = false;
    await fetch({ auto: true });
    expect(errorToasts()).toHaveLength(1);
    expect(rows().find((n) => n.key === "fetchFailing:/repo")?.count).toBe(2);
  });

  it("files nothing for a fetch that brought nothing, and one row when upstream moved", async () => {
    const head = useRepoStore.getState().branches[0];
    handlers.git_fetch = () => null;
    handlers.list_branches = () => [head];
    await useRepoStore.getState().fetch({ auto: true });
    expect(rows()).toHaveLength(0);

    handlers.list_branches = () => [{ ...head, behind: 4 }];
    await useRepoStore.getState().fetch({ auto: true });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      status: "info",
      key: "upstream:/repo:main",
      titleKey: "notifications.gitUpstreamCommits",
      params: { n: 4, upstream: "origin/main" },
    });
    expect(rows()[0].actions?.[0].id).toBe("git.pull");
  });
});

describe("pull", () => {
  it("asks how to reconcile diverged branches and pulls with the answer", async () => {
    handlers.git_pull = () => {
      throw "PULL_DIVERGED: git pull failed: fatal: Need to specify how to reconcile divergent branches.";
    };
    const pending = useRepoStore.getState().pull();
    const request = await until(() => useGitDialogStore.getState().pullChoice);
    expect(request.branch).toBe("main");
    expect(request.upstream).toBe("origin/main");
    request.resolve({ mode: "rebase", remember: true });
    await pending;
    expect(called("git_pull_with").map((c) => c.args)).toEqual([{ repoPath: "/repo", mode: "rebase", remember: true }]);
    expect(errorToasts()).toHaveLength(0);
  });

  it("does nothing more when the choice is cancelled", async () => {
    handlers.git_pull = () => {
      throw "PULL_DIVERGED: git pull failed";
    };
    const pending = useRepoStore.getState().pull();
    (await until(() => useGitDialogStore.getState().pullChoice)).resolve(null);
    await pending;
    expect(called("git_pull_with")).toHaveLength(0);
    expect(useRepoStore.getState().remoteOp).toBeNull();
  });

  it("treats a pull that stopped on conflicts as work to do, not as an error", async () => {
    handlers.git_pull = () => {
      throw "OPERATION_CONFLICTS: merge";
    };
    handlers.get_operation_state = () => ({ kind: "merge", sequenced: false, conflicts: ["a.txt"], message: "Merge" });
    await useRepoStore.getState().pull();
    expect(errorToasts()).toHaveLength(0);
    expect(useRepoStore.getState().operation).toBe("merge");
    expect(useRepoStore.getState().conflicts).toEqual([{ path: "a.txt" }]);
    const waiting = useNotificationStore.getState().items.find((n) => n.key === "pullConflicts:/repo");
    expect(waiting).toMatchObject({ status: "action", target: { view: "changes" } });
    expect(waiting?.resolvedAt).toBeUndefined();

    // Conflicts gone: no longer waiting.
    handlers.get_operation_state = () => ({ kind: null, sequenced: false, conflicts: [], message: null });
    await useRepoStore.getState().refreshMergeState();
    expect(useNotificationStore.getState().items.find((n) => n.key === "pullConflicts:/repo")?.resolvedAt).toBeDefined();
  });
});

describe("push", () => {
  it("offers a force push with lease, naming the branch and remote, when the push is rejected", async () => {
    handlers.git_push = () => {
      throw "PUSH_REJECTED: git push failed:  ! [rejected] main -> main (non-fast-forward)";
    };
    const pending = useRepoStore.getState().push(false);
    const request = await until(() => useConfirmStore.getState().request);
    expect(request.danger).toBe(true);
    expect(request.message).toContain("main");
    expect(request.message).toContain("origin/main");
    useConfirmStore.getState().respond(true);
    await pending;
    expect(called("git_push_force_with_lease")).toHaveLength(1);
  });

  it("never forces when the confirmation is declined", async () => {
    handlers.git_push = () => {
      throw "PUSH_REJECTED: git push failed";
    };
    const pending = useRepoStore.getState().push(false);
    await until(() => useConfirmStore.getState().request);
    useConfirmStore.getState().respond(false);
    await pending;
    expect(called("git_push_force_with_lease")).toHaveLength(0);
  });

  it("publishing with no remote asks for a URL, adds it as origin, and publishes", async () => {
    let pushes = 0;
    handlers.git_push = () => {
      pushes += 1;
      if (pushes === 1) throw "NO_REMOTE: this repository has no remote";
      return null;
    };
    const pending = useRepoStore.getState().push(true);
    const request = await until(() => usePromptStore.getState().request);
    expect(request.validate?.("not a url")).not.toBeNull();
    expect(request.validate?.("https://example.com/o/r.git")).toBeNull();
    usePromptStore.getState().respond("https://example.com/o/r.git");
    await pending;
    expect(called("add_remote").map((c) => c.args)).toEqual([
      { repoPath: "/repo", name: "origin", url: "https://example.com/o/r.git" },
    ]);
    expect(called("git_push").map((c) => c.args.setUpstream)).toEqual([true, true]);
  });

  it("publishing with no remote and a connected account creates the repository and pushes with its credential", async () => {
    handlers.git_push = () => {
      throw "NO_REMOTE: this repository has no remote";
    };
    const targets = [{ provider: "gitlab", account: "gitlab.com", owners: [{ id: "7", label: "ana" }], visibilities: ["private", "internal", "public"], error: null }];
    handlers.publish_targets = () => targets;
    const { useGitDialogStore } = await import("./gitDialogStore");
    const pending = useRepoStore.getState().push(true);
    const request = await until(() => useGitDialogStore.getState().publish);
    expect(request.targets).toEqual(targets);
    expect(request.name).toBe("repo");
    useGitDialogStore.getState().answerPublish({ cloneUrl: "https://gitlab.com/ana/repo.git", provider: "gitlab", account: "gitlab.com" });
    await pending;
    expect(called("add_remote").map((c) => c.args)).toEqual([{ repoPath: "/repo", name: "origin", url: "https://gitlab.com/ana/repo.git" }]);
    expect(called("publish_push").map((c) => c.args)).toEqual([{ repoPath: "/repo", provider: "gitlab", account: "gitlab.com" }]);
  });

  it("publishing a repository with no commit offers the first commit, then publishes", async () => {
    let pushes = 0;
    handlers.git_push = () => {
      pushes += 1;
      if (pushes === 1) throw "NO_REMOTE: this repository has no remote";
      return null;
    };
    handlers.commit = () => "abc";
    useRepoStore.setState({
      status: { ...EMPTY_STATUS, head_oid: null } as never,
      branches: [{ name: "main", is_head: true, is_remote: false, upstream: null, ahead: 0, behind: 0, target: null, tip_time: null, is_locked: false, locked_by_rule: false }] as never,
    });
    const pending = useRepoStore.getState().push(true);
    const confirm = await until(() => useConfirmStore.getState().request);
    expect(confirm.danger).toBe(false);
    useConfirmStore.getState().respond(true);
    const request = await until(() => usePromptStore.getState().request);
    usePromptStore.getState().respond("https://example.com/o/r.git");
    await pending;
    expect(called("stage_all")).toHaveLength(1);
    expect(called("commit").map((c) => c.args.message)).toEqual(["Initial commit"]);
    expect(request).toBeTruthy();
    expect(called("add_remote")).toHaveLength(1);
  });

  it("a dismissed GitHub dialog publishes nothing and says nothing", async () => {
    handlers.git_push = () => {
      throw "NO_REMOTE: this repository has no remote";
    };
    handlers.publish_targets = () => [{ provider: "github", account: "github.com", owners: [{ id: "ana", label: "ana" }], visibilities: ["private", "public"], error: null }];
    const { useGitDialogStore } = await import("./gitDialogStore");
    const pending = useRepoStore.getState().push(true);
    await until(() => useGitDialogStore.getState().publish);
    useGitDialogStore.getState().answerPublish(null);
    await pending;
    expect(called("add_remote")).toHaveLength(0);
    expect(useRepoStore.getState().error).toBeNull();
  });
});

describe("branch delete", () => {
  it("says how many commits the delete would lose", async () => {
    handlers.branch_unmerged_count = () => 3;
    const pending = useRepoStore.getState().deleteBranch("feature", false);
    const request = await until(() => useConfirmStore.getState().request);
    expect(request.danger).toBe(true);
    expect(request.flow?.note).toContain("3");
    useConfirmStore.getState().respond(false);
    await pending;
    expect(called("delete_branch")).toHaveLength(0);
  });
});

describe("operation state", () => {
  it("shows conflicts whatever the operation, and none", async () => {
    handlers.get_operation_state = () => ({ kind: null, sequenced: false, conflicts: ["x.txt"], message: null });
    await useRepoStore.getState().refreshMergeState();
    expect(useRepoStore.getState().operation).toBeNull();
    expect(useRepoStore.getState().conflicts).toEqual([{ path: "x.txt" }]);

    handlers.get_operation_state = () => ({ kind: "rebase", sequenced: true, conflicts: [], message: null });
    await useRepoStore.getState().refreshMergeState();
    expect(useRepoStore.getState().operation).toBe("rebase");
    expect(useRepoStore.getState().operationSequenced).toBe(true);
  });
});

describe("line staging", () => {
  const selection = {
    file_path: "a.txt",
    lines: [{ origin: "+", content: "new", old_lineno: null, new_lineno: 2 }],
  };

  it("sends the drawn lines as they are and refreshes", async () => {
    expect(await useRepoStore.getState().stageLines(selection)).toBe(true);
    expect(called("stage_lines").map((c) => c.args)).toEqual([{ repoPath: "/repo", selection }]);
    expect(called("get_status").length).toBeGreaterThan(0);
  });

  it("reports a stale selection in words and says nothing was written", async () => {
    handlers.discard_lines = () => {
      throw "LINES_STALE: a.txt";
    };
    expect(await useRepoStore.getState().discardLines(selection)).toBe(false);
    expect(errorToasts().map((toast) => toast.message)).toEqual([
      "Those lines moved — the file changed after it was drawn. Nothing was modified; select them again.",
    ]);
  });
});

describe("commit through git", () => {
  it("shows what a refusing hook printed instead of a toast, and keeps the message", async () => {
    const { useGitOutputStore } = await import("./gitOutputStore");
    useGitOutputStore.setState({ failure: null });
    handlers.commit = () => {
      throw "HOOK_FAILED: lint: 2 problems\n  a.ts:3 no-unused-vars";
    };
    expect(await useRepoStore.getState().commitChanges("feat: x")).toBe(false);
    expect(useGitOutputStore.getState().failure).toEqual({
      kind: "hook",
      output: "lint: 2 problems\n  a.ts:3 no-unused-vars",
    });
    expect(errorToasts()).toHaveLength(0);
  });
});

describe("cancelling a remote operation", () => {
  const CANCELLED = "GIT_REMOTE: cancelled\ngit fetch was cancelled";
  const infoToasts = () => useToastStore.getState().toasts.filter((t) => t.type === "info");

  beforeEach(() => {
    useRepoStore.setState({ remoteOpSilent: false, remoteProgress: {}, error: null });
  });

  it("settles a cancelled fetch quietly: an info toast, no error, lock and progress released", async () => {
    handlers.git_fetch = () => {
      useRepoStore.getState().applyRemoteProgress({
        repoPath: "/repo",
        operation: "fetch",
        line: "Receiving objects:  45%",
        phase: "Receiving objects",
        percent: 45,
      });
      expect(useRepoStore.getState().remoteProgress["/repo"]?.percent).toBe(45);
      throw CANCELLED;
    };
    await useRepoStore.getState().fetch();
    const s = useRepoStore.getState();
    expect(errorToasts()).toHaveLength(0);
    expect(infoToasts()).toHaveLength(1);
    expect(s.error).toBeNull();
    expect(s.remoteOp).toBeNull();
    expect(s.remoteProgress).toEqual({});
  });

  it("settles a cancelled push quietly", async () => {
    handlers.git_push = () => {
      throw "GIT_REMOTE: cancelled\ngit push was cancelled";
    };
    await useRepoStore.getState().push(false);
    expect(errorToasts()).toHaveLength(0);
    expect(useRepoStore.getState().error).toBeNull();
    expect(useRepoStore.getState().remoteOp).toBeNull();
  });

  it("settles a cancelled pull as 'cancelled', not failed", async () => {
    handlers.git_pull = () => {
      throw "GIT_REMOTE: cancelled\ngit pull was cancelled";
    };
    await useRepoStore.getState().pull();
    expect(errorToasts()).toHaveLength(0);
    expect(useRepoStore.getState().error).toBeNull();
    expect(useRepoStore.getState().remoteOp).toBeNull();
  });

  it("never cancels, or shows progress for, the background fetch", async () => {
    useRepoStore.setState({ remoteOp: "fetch", remoteOpSilent: true });
    await useRepoStore.getState().cancelRemoteOp();
    expect(called("git_cancel_remote_op")).toHaveLength(0);
    useRepoStore.getState().applyRemoteProgress({ repoPath: "/repo", operation: "fetch", line: "x", phase: "p", percent: 1 });
    expect(useRepoStore.getState().remoteProgress).toEqual({});
  });

  it("cancels the user's own operation in the open repository", async () => {
    useRepoStore.setState({ remoteOp: "pull", remoteOpSilent: false });
    await useRepoStore.getState().cancelRemoteOp();
    expect(called("git_cancel_remote_op")).toHaveLength(1);
    expect(called("git_cancel_remote_op")[0].args.repoPath).toBe("/repo");
  });
});

describe("a remote op belongs to its repository", () => {
  it("a push in one repository leaves another free, and comes back locked to its own", async () => {
    let finish: () => void = () => {};
    handlers.git_push = () => new Promise<void>((resolve) => (finish = resolve));
    const touched: string[] = [];
    const onTouched = (e: Event) => touched.push((e as CustomEvent<{ path: string }>).detail.path);
    // Node has no `window`; an EventTarget is all `touchedElsewhere` needs.
    vi.stubGlobal("window", new EventTarget());
    window.addEventListener("cf:repo-touched", onTouched);

    const pushing = useRepoStore.getState().push(false);
    await until(() => called("git_push").length > 0);
    expect(useRepoStore.getState().remoteOp).toBe("push");

    // Switch away mid-push: the other repository is not locked by it.
    await useRepoStore.getState().setRepoPath("/other");
    expect(useRepoStore.getState().remoteOp).toBeNull();
    expect(useRepoStore.getState().busy).toBe(false);

    // Back: the push is still this repository's.
    await useRepoStore.getState().setRepoPath("/repo");
    expect(useRepoStore.getState().remoteOp).toBe("push");

    // Away again when it lands: the shown repository is untouched, the pushed one is told.
    await useRepoStore.getState().setRepoPath("/other");
    finish();
    await pushing;
    expect(useRepoStore.getState().remoteOp).toBeNull();
    expect(touched).toContain("/repo");
    await useRepoStore.getState().setRepoPath("/repo");
    expect(useRepoStore.getState().remoteOp).toBeNull();
    vi.unstubAllGlobals();
  });

  it("a commit in one repository does not grey out another's", async () => {
    let finish: () => void = () => {};
    handlers.commit = () => new Promise<string>((resolve) => (finish = () => resolve("oid")));
    const committing = useRepoStore.getState().commitChanges("msg");
    await until(() => called("commit").length > 0);
    expect(useRepoStore.getState().busy).toBe(true);
    await useRepoStore.getState().setRepoPath("/other");
    expect(useRepoStore.getState().busy).toBe(false);
    finish();
    await committing;
    expect(useRepoStore.getState().busy).toBe(false);
  });
});
