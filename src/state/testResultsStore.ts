import { create } from "zustand";
import { readFileText } from "../lib/tauri/commands";
import { testCommand, testLanguageOf } from "../lib/testCommand";
import { findTestManifest, runTestCommand, type TestRunResult } from "../lib/testRun";
import { currentPlatform } from "../lib/platform";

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
    try {
      const result = await runTestCommand(repoPath, command.cwd, command.command);
      set((state) =>
        setEntry(state, repoPath, key, {
          status: result.code === 0 ? "passed" : "failed",
          result: { ...result, output: `$ ${command.command}\n\n${result.output}` },
        }),
      );
    } catch (error) {
      set((state) => setEntry(state, repoPath, key, { status: "failed", result: { code: null, output: String(error), millis: 0 } }));
    }
    return "started";
  },

  showOutput: (repoPath, key) => set({ reveal: { repoPath, key, seq: ++revealSeq } }),
}));
