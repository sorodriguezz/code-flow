import { useEffect, useId, useRef } from "react";
import type { editor as MonacoEditorNS, IDisposable, languages } from "monaco-editor";
import type { Monaco } from "@monaco-editor/react";
import { testCommand, testLanguageOf, testLensTargets, testNameAt, type TestLanguage } from "../../lib/testCommand";
import { findTestManifest } from "../../lib/testRun";
import { parseTestFailure } from "../../lib/testFailure";
import { adapterById } from "../../lib/debugAdapters";
import { readFileText } from "../../lib/tauri/commands";
import { currentPlatform } from "../../lib/platform";
import { testKey, useTestResultsStore, type TestResultEntry } from "../../state/testResultsStore";
import { useEditorPanelStore } from "../../state/editorPanelStore";
import { useDebugStore } from "../../state/debugStore";
import { pushErrorToast } from "../../state/toastStore";
import type { TranslationKey } from "../../lib/i18n/translations";
import "./editorExtras.css";

/**
 * «Ejecutar · Depurar» over every test in a test file, a ▶ / ✓ / ✗ beside it in the lines lane, and
 * — when a run failed — the runner's own words about why, under the line it failed on.
 *
 * Runs go through `testResultsStore`, the same store the Tests tab lists, so a test run from either
 * place shows its result in both. Debugging reuses the app's debugger: Node for vitest and jest
 * (the runner's own entry script, one file, no parallel workers), debugpy for pytest.
 *
 * # Why the lines lane and not the glyph margin
 *
 * The same reason `usePackageJsonLens` gives for its script arrows: the glyph margin is the
 * breakpoints', and a click there sets one no matter who else listens. The change peek yields this
 * lane to a `cf-test-glyph` line (see its `onMouseDown` in `EditorPane`).
 */

interface Options {
  repoPath: string;
  /** The file on screen, relative to the repository. */
  activePath: string | null;
  packageManager: "npm" | "pnpm" | "yarn" | "bun";
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

interface Target {
  name: string;
  line: number;
  suite: boolean;
}

const NONE: Record<string, TestResultEntry> = {};

export function useTestLens(
  editor: MonacoEditorNS.IStandaloneCodeEditor | null,
  monaco: Monaco | null,
  { repoPath, activePath, packageManager, t }: Options,
) {
  const scope = useId();
  const opts = useRef({ repoPath, activePath, packageManager, t });
  opts.current = { repoPath, activePath, packageManager, t };
  /** Rescans and redraws — set by the effect below, called when the pane's path changes. */
  const repaint = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!editor || !monaco) return;
    const disposables: IDisposable[] = [];
    let targets: Target[] = [];
    let language: TestLanguage | null = null;
    let marks: MonacoEditorNS.IEditorDecorationsCollection | null = null;
    let zoneIds: string[] = [];
    let refreshLenses: (() => void) | null = null;

    const results = () => useTestResultsStore.getState().byRepo[opts.current.repoPath] ?? NONE;
    const entryFor = (target: Target) => {
      const path = opts.current.activePath;
      return path ? results()[testKey(path, target.name)] : undefined;
    };

    const scan = () => {
      const model = editor.getModel();
      const path = opts.current.activePath;
      if (!model || !path || model.uri.path.split("/").pop() !== path.split("/").pop()) {
        language = null;
        targets = [];
        return;
      }
      // Most files are not tests, and the name says so without reading the buffer on every keystroke.
      // Only Rust decides by content (`#[test]` in any `.rs`).
      if (!testLanguageOf(path, "") && !path.endsWith(".rs")) {
        language = null;
        targets = [];
        return;
      }
      const text = model.getValue();
      language = testLanguageOf(path, text);
      targets = language ? testLensTargets(language, text) : [];
    };

    const run = (target: Target) => {
      const { repoPath: repo, activePath: path, packageManager: manager, t: tr } = opts.current;
      if (!path) return;
      void useTestResultsStore
        .getState()
        .run(repo, path, { name: target.name, line: target.line }, manager)
        .then((outcome) => {
          if (outcome === "noRunner") pushErrorToast(tr("tests.noRunner"));
        });
    };

    const debug = async (target: Target) => {
      const { repoPath: repo, activePath: path, t: tr } = opts.current;
      if (!path || !language) return;
      const root = repo.replace(/[\\/]+$/, "");
      const model = editor.getModel();
      const text = model?.getValue() ?? (await readFileText(repo, path).catch(() => ""));
      const name = testNameAt(language, text, target.line) ?? target.name;
      if (language === "python") {
        // pytest under debugpy: a module, no program — `debugStore` drops an empty `program`.
        const run = testCommand({ language, path, text, manifest: null, packageManager: "npm", windows: currentPlatform() === "windows", line: target.line });
        const nodeId = run?.command.match(/"([^"]+)"\s*$/)?.[1] ?? path;
        await useDebugStore.getState().start(root, "", adapterById("python"), undefined, {
          launch: { type: "python", request: "launch", module: "pytest", args: [nodeId], cwd: root, program: "", justMyCode: false },
        });
        useDebugStore.setState({ wantsPanel: true });
        return;
      }
      if (language !== "js") {
        pushErrorToast(tr("testLens.noDebug"));
        return;
      }
      const manifest = await findTestManifest(repo, path, language);
      const dir = manifest?.dir ?? "";
      const cwd = dir ? `${root}/${dir}` : root;
      const rel = dir && path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : path;
      const pkg = manifest?.text ?? "";
      const filter = ["-t", name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")];
      let program: string | null = null;
      let args: string[] = [];
      if (/"vitest"/.test(pkg)) {
        program = `${cwd}/node_modules/vitest/vitest.mjs`;
        // One file, in one worker, so the breakpoints the debugger set are in the process it follows.
        args = ["run", rel, "--no-file-parallelism", ...filter];
      } else if (/"jest"/.test(pkg)) {
        program = `${cwd}/node_modules/jest/bin/jest.js`;
        args = ["--runInBand", rel, ...filter];
      }
      if (!program) {
        pushErrorToast(tr("testLens.noDebugRunner"));
        return;
      }
      await useDebugStore.getState().start(cwd, program, adapterById("node"), undefined, { args });
      useDebugStore.setState({ wantsPanel: true });
    };

    const commands = { run: `cf.test.run.${scope}`, debug: `cf.test.debug.${scope}`, show: `cf.test.show.${scope}` };
    disposables.push(
      monaco.editor.registerCommand(commands.run, (_ctx: unknown, line: number) => {
        const target = targets.find((x) => x.line === line);
        if (target) run(target);
      }),
      monaco.editor.registerCommand(commands.debug, (_ctx: unknown, line: number) => {
        const target = targets.find((x) => x.line === line);
        if (target) void debug(target).catch((e: unknown) => pushErrorToast(String(e)));
      }),
      monaco.editor.registerCommand(commands.show, (_ctx: unknown, key: string) => showInTests(key)),
    );

    const showInTests = (key: string) => {
      useEditorPanelStore.setState({ open: true, tab: "tests" });
      useTestResultsStore.getState().showOutput(opts.current.repoPath, key);
    };

    const drawMarks = () => {
      const { t: tr } = opts.current;
      marks?.clear();
      if (!targets.length) {
        marks = null;
        return;
      }
      marks = editor.createDecorationsCollection(
        targets.map((target) => {
          const status = entryFor(target)?.status ?? "idle";
          const tip =
            status === "passed" ? "testLens.glyphPassed" : status === "failed" ? "testLens.glyphFailed" : "testLens.glyph";
          return {
            range: new monaco.Range(target.line, 1, target.line, 1),
            options: {
              linesDecorationsClassName: `cf-test-glyph cf-test-${status}`,
              linesDecorationsTooltip: tr(tip, { name: target.name }),
              stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
            },
          };
        }),
      );
    };

    /** The failure under its line: a view zone, so it pushes the code down instead of covering it. */
    const drawZones = () => {
      const model = editor.getModel();
      const path = opts.current.activePath;
      editor.changeViewZones((access) => {
        for (const id of zoneIds) access.removeZone(id);
        zoneIds = [];
        if (!model || !path) return;
        const seen = new Set<number>();
        for (const target of targets) {
          const entry = entryFor(target);
          if (entry?.status !== "failed" || !entry.result) continue;
          const failure = parseTestFailure(entry.result.output, path);
          const line = failure?.line && failure.line <= model.getLineCount() ? failure.line : target.line;
          if (seen.has(line)) continue;
          seen.add(line);
          const dom = document.createElement("div");
          dom.className = "cf-test-failure";
          const box = document.createElement("div");
          box.className = "cf-test-failure-box";
          const message = document.createElement("span");
          message.className = "cf-test-failure-message";
          message.textContent = failure?.message || opts.current.t("testLens.failed");
          const link = document.createElement("button");
          link.type = "button";
          link.className = "cf-test-failure-link";
          link.textContent = opts.current.t("testLens.showInTests");
          const key = testKey(path, target.name);
          link.addEventListener("mousedown", (event) => {
            event.preventDefault();
            event.stopPropagation();
            showInTests(key);
          });
          box.append(message, link);
          dom.append(box);
          const lineHeight = editor.getOption(monaco.editor.EditorOption.lineHeight);
          zoneIds.push(access.addZone({ afterLineNumber: line, heightInPx: lineHeight + 12, domNode: dom }));
        }
      });
    };

    const provider: languages.CodeLensProvider = {
      onDidChange: (listener, self) => {
        refreshLenses = () => listener.call(self, provider);
        return { dispose: () => (refreshLenses = null) };
      },
      provideCodeLenses: (model) => {
        if (model !== editor.getModel() || !targets.length) return { lenses: [], dispose: () => undefined };
        const tr = opts.current.t;
        const lenses: languages.CodeLens[] = [];
        for (const target of targets) {
          const range = new monaco.Range(target.line, 1, target.line, 1);
          lenses.push(
            { range, command: { id: commands.run, title: `$(play) ${tr("testLens.run")}`, arguments: [target.line] } },
            { range, command: { id: commands.debug, title: `$(debug-alt) ${tr("testLens.debug")}`, arguments: [target.line] } },
          );
          const entry = entryFor(target);
          const path = opts.current.activePath ?? "";
          if (entry?.status === "running") lenses.push({ range, command: { id: "", title: `$(loading~spin) ${tr("testLens.running")}` } });
          else if (entry?.status === "passed")
            lenses.push({
              range,
              command: {
                id: commands.show,
                title: `$(check) ${tr("testLens.passed", { ms: `${entry.result?.millis ?? 0} ms` })}`,
                arguments: [testKey(path, target.name)],
              },
            });
          else if (entry?.status === "failed")
            lenses.push({ range, command: { id: commands.show, title: `$(error) ${tr("testLens.failed")}`, arguments: [testKey(path, target.name)] } });
        }
        return { lenses, dispose: () => undefined };
      },
    };

    const redraw = () => {
      drawMarks();
      drawZones();
      refreshLenses?.();
    };
    scan();
    disposables.push(monaco.languages.registerCodeLensProvider("*", provider));
    redraw();
    repaint.current = () => {
      scan();
      redraw();
    };

    let pending = 0;
    disposables.push(
      editor.onDidChangeModelContent(() => {
        // A scan is a regex pass over the file; batched to one per frame while typing.
        if (pending) return;
        pending = requestAnimationFrame(() => {
          pending = 0;
          const before = targets.map((x) => `${x.line}:${x.name}`).join("|");
          scan();
          if (targets.map((x) => `${x.line}:${x.name}`).join("|") !== before) redraw();
        });
      }),
      editor.onDidChangeModel(() => {
        scan();
        redraw();
      }),
      editor.onMouseDown((event) => {
        if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS) return;
        const line = event.target.position?.lineNumber;
        const target = line ? targets.find((x) => x.line === line) : undefined;
        if (!target) return;
        event.event.stopPropagation();
        run(target);
      }),
    );
    const unsubscribe = useTestResultsStore.subscribe((state, prev) => {
      if (state.byRepo[opts.current.repoPath] !== prev.byRepo[opts.current.repoPath]) redraw();
    });

    return () => {
      cancelAnimationFrame(pending);
      repaint.current = null;
      unsubscribe();
      for (const item of disposables) item.dispose();
      marks?.clear();
      editor.changeViewZones((access) => {
        for (const id of zoneIds) access.removeZone(id);
      });
    };
  }, [editor, monaco, scope]);

  // A different file on screen: the targets are about the model, which `onDidChangeModel` already
  // rescans — but the path that keys the results comes from the pane, so it is followed too.
  useEffect(() => {
    repaint.current?.();
  }, [activePath]);
}
