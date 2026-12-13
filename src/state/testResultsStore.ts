import { create } from "zustand";
import { readFileText } from "../lib/tauri/commands";
import { testCommand, testLanguageOf } from "../lib/testCommand";
import { findTestManifest, runTestCommand, type TestRunResult } from "../lib/testRun";
import { currentPlatform } from "../lib/platform";
import { notify } from "./notificationStore";
import { useWorkspaceStore } from "./workspaceStore";
import { projectViewOnScreen } from "../lib/notifyGaps";

/** A run shorter than this was waited for; a longer one the user has likely walked away from. */
const LONG_RUN_MS = 20_000;

/**
 * Files how a long test run ended when its results are not on screen — the editor of that repository,
 * where the gutter and the Tests tab show them. A short one, or one in front of the user, says
 * nothing beyond the ✓ or ✗ it draws.
 */
function announceRun(repoPath: string, path: string, test: string | undefined, passed: boolean, millis: number) {
  if (millis < LONG_RUN_MS) return;
  const { projectsByWorkspace } = useWorkspaceStore.getState();
  const project = Object.values(projectsByWorkspace)
    .flat()
    .find((p) => p.local_path === repoPath);
  if (project && projectViewOnScreen("editor", project.id)) return;
  const file = path.split(/[\\/]/).pop() ?? path;
  notify({
    source: "editor",
    workspaceId: project?.workspace_id ?? useWorkspaceStore.getState().activeWorkspaceId,
    titleKey: passed ? "notifications.gaps.testsPassed" : "notifications.gaps.testsFailed",
    detail: test ? `${file} › ${test}` : file,
    status: passed ? "success" : "error",
    target: project ? { view: "editor", projectId: project.id } : { view: "editor" },
    key: `testRun:${repoPath}:${testKey(path, test)}`,
  });
}

/**
 * The result of every test run in this window, per repository — what the Tests tab lists and what
 * the editor draws beside each test (`useTestLens`).
 *
 * It used to be a module-level map inside `TestsView`, bumped by hand. The editor's own ▶ over each
 * test has to show the same ✓ or ✗ the tab shows, and update the moment either of them finishes a
 * run, so the map became a store both can subscribe to.
 *
 * Session-only, like before: a result is about the code as it was when it ran.
 */

export type TestStatus = "running" | "passed" | "failed";

export interface TestResultEntry {
  status: TestStatus;
  result?: TestRunResult;
}

/** One run's key: the file, or `file::test`. */
export const testKey = (path: string, test?: string) => (test ? `${path}::${test}` : path);

export type RunTestOutcome = "started" | "running" | "noLanguage" | "noRunner";

interface TestResultsState {
  byRepo: Record<string, Record<string, TestResultEntry>>;
  /** The key whose output the Tests tab should open on — set by «ver en Pruebas» in the editor. */
  reveal: { repoPath: string; key: string; seq: number } | null;
  /** Runs a file, or one test in it (`test.line` is where it is declared), to the end. */
  run: (
    repoPath: string,
    path: string,
    test: { name: string; line: number } | undefined,
    packageManager: "npm" | "pnpm" | "yarn" | "bun",
  ) => Promise<RunTestOutcome>;
  showOutput: (repoPath: string, key: string) => void;
}

const setEntry = (state: TestResultsState, repoPath: string, key: string, entry: TestResultEntry) => ({
  byRepo: { ...state.byRepo, [repoPath]: { ...(state.byRepo[repoPath] ?? {}), [key]: entry } },
});

let revealSeq = 0;

export const useTestResultsStore = create<TestResultsState>((set, get) => ({
  byRepo: {},
  reveal: null,

  run: async (repoPath, path, test, packageManager) => {
    const key = testKey(path, test?.name);
    if (get().byRepo[repoPath]?.[key]?.status === "running") return "running";
    const text = await readFileText(repoPath, path).catch(() => "");
    const language = testLanguageOf(path, text);
    if (!language) return "noLanguage";
    const manifest = await findTestManifest(repoPath, path, language);
    const command = testCommand({
      language,
      path,
      text,
      manifest,
      packageManager,
      windows: currentPlatform() === "windows",
      line: test?.line,
    });
    if (!command) return "noRunner";
    set((state) => setEntry(state, repoPath, key, { status: "running" }));
    const startedAt = Date.now();
    try {
      const result = await runTestCommand(repoPath, command.cwd, command.command);
      announceRun(repoPath, path, test?.name, result.code === 0, Date.now() - startedAt);
      set((state) =>
        setEntry(state, repoPath, key, {
          status: result.code === 0 ? "passed" : "failed",
          result: { ...result, output: `$ ${command.command}\n\n${result.output}` },
        }),
      );
    } catch (error) {
      set((state) => setEntry(state, repoPath, key, { status: "failed", result: { code: null, output: String(error), millis: 0 } }));
      announceRun(repoPath, path, test?.name, false, Date.now() - startedAt);
    }
    return "started";
  },

  showOutput: (repoPath, key) => set({ reveal: { repoPath, key, seq: ++revealSeq } }),
}));
