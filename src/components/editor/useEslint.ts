import { useEffect } from "react";
import type { Monaco } from "@monaco-editor/react";
import type { editor, languages, IDisposable } from "monaco-editor";
import { MODEL_SCHEME, relPathFromModelUri } from "../../lib/editorModel";
import {
  countMessages,
  disableComment,
  eslintCanLint,
  eslintFix,
  eslintLint,
  fixesForRule,
  toMarkers,
  toProblems,
  type EslintFix,
  type EslintMessage,
  type EslintRuleMeta,
} from "../../lib/eslint";
import { lineEdits } from "../../lib/formatting";
import { openExternalUrl } from "../../lib/tauri/commands";
import { reportSoon } from "../../state/problemsStore";
import { useEslintStore } from "../../state/eslintStore";
import { translate } from "../../state/languageStore";
import { pushErrorToast, pushInfoToast, pushSuccessToast, pushWarningToast } from "../../state/toastStore";

/**
 * The repository's own ESLint in the editor: squiggles, the Problems panel, quick fixes and
 * "Corregir todo con ESLint" — `lib/eslint` for the data, `eslint.rs` for the process.
 *
 * Installed once per Monaco instance, like the language servers' diagnostics: every model of a
 * project a pane has registered is linted when it opens and after each pause in typing
 * ([`DEBOUNCE_MS`]). Only the newest answer for a model lands — one about text that has changed
 * since is dropped, and the change that made it stale has already asked again. A repository with no
 * ESLint is asked once and then left alone for a minute at a time (it may get one installed).
 */

const OWNER = "eslint";
const DEBOUNCE_MS = 450;
/** A bundle or a generated file this large is not something anyone lints by hand. */
const MAX_CHARS = 1_000_000;
/** How long a repository that answered "no ESLint" is not asked again. */
const UNAVAILABLE_RETRY_MS = 60_000;
/** A save waits at most this long for ESLint's fixes, then goes ahead as typed. */
const SAVE_FIX_TIMEOUT_MS = 4_000;

const LANGUAGES = ["javascript", "typescript", "html", "vue", "svelte", "astro"];

interface ModelLint {
  version: number;
  messages: EslintMessage[];
  rules: Record<string, EslintRuleMeta>;
}

interface Target {
  projectId: string;
  repoPath: string;
  relPath: string;
}

const lints = new WeakMap<editor.ITextModel, ModelLint>();
const timers = new WeakMap<editor.ITextModel, ReturnType<typeof setTimeout>>();
/** Project id → repository path, for every project an Editor pane has shown. */
const projects = new Map<string, string>();
/** The project whose problems go to the Problems panel — the one the Editor last showed. */
let activeProject: string | null = null;
const unavailableAt = new Map<string, number>();
let installedOn: Monaco | null = null;

function targetOf(model: editor.ITextModel): Target | null {
  if (model.uri.scheme !== MODEL_SCHEME) return null;
  const raw = model.uri.path.replace(/^\/+/, "");
  const slash = raw.indexOf("/");
  if (slash < 0) return null;
  const projectId = raw.slice(0, slash);
  const repoPath = projects.get(projectId);
  const relPath = relPathFromModelUri(model.uri, projectId);
  if (!repoPath || !relPath || !eslintCanLint(relPath)) return null;
  return { projectId, repoPath, relPath };
}

function clear(monaco: Monaco, model: editor.ITextModel, target: Target | null): void {
  lints.delete(model);
  if (!model.isDisposed()) monaco.editor.setModelMarkers(model, OWNER, []);
  if (target && target.projectId === activeProject) reportSoon(OWNER, target.relPath, []);
  useEslintStore.getState().setFile(model.uri.toString(), null);
}

function schedule(monaco: Monaco, model: editor.ITextModel, delay = DEBOUNCE_MS): void {
  clearTimeout(timers.get(model));
  timers.set(
    model,
    setTimeout(() => void lintNow(monaco, model), delay),
  );
}

async function lintNow(monaco: Monaco, model: editor.ITextModel): Promise<void> {
  if (model.isDisposed()) return;
  const target = targetOf(model);
  if (!target) return;
  const since = unavailableAt.get(target.repoPath);
  if (since !== undefined && Date.now() - since < UNAVAILABLE_RETRY_MS) return;
  const text = model.getValue();
  if (text.length > MAX_CHARS) return clear(monaco, model, target);
  const version = model.getVersionId();
  const key = model.uri.toString();
  const store = useEslintStore.getState();
  if (!lints.has(model)) store.setFile(key, { state: "running" });
  let outcome;
  try {
    outcome = await eslintLint(target.repoPath, target.relPath, text);
  } catch (e) {
    if (!model.isDisposed()) store.setFile(key, { state: "error", message: String(e) });
    return;
  }
  if (model.isDisposed()) return;
  switch (outcome.kind) {
    case "skipped":
      return;
    case "unavailable":
      unavailableAt.set(target.repoPath, Date.now());
      store.setUnavailable(target.repoPath, true);
      return clear(monaco, model, target);
    case "ignored":
      return clear(monaco, model, target);
    case "error":
      store.setFile(key, { state: "error", message: outcome.message });
      return;
    case "fixed":
      return;
    case "linted": {
      unavailableAt.delete(target.repoPath);
      store.setUnavailable(target.repoPath, false);
      // Typed over while ESLint ran: this answer is about text that is gone, and the edit that made
      // it stale has already scheduled the next one.
      if (model.getVersionId() !== version) return;
      lints.set(model, { version, messages: outcome.messages, rules: outcome.rules });
      monaco.editor.setModelMarkers(
        model,
        OWNER,
        toMarkers(outcome.messages, outcome.rules, model).map((m) => ({
          ...m,
          severity: m.severity === "error" ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
        })),
      );
      if (target.projectId === activeProject) reportSoon(OWNER, target.relPath, toProblems(outcome.messages));
      store.setFile(key, { state: "linted", ...countMessages(outcome.messages) });
    }
  }
}

function attach(monaco: Monaco, model: editor.ITextModel): void {
  if (model.uri.scheme !== MODEL_SCHEME) return;
  const changes = model.onDidChangeContent(() => schedule(monaco, model));
  model.onWillDispose(() => {
    changes.dispose();
    clearTimeout(timers.get(model));
    clear(monaco, model, targetOf(model));
  });
  schedule(monaco, model, 60);
}

/** Offset fixes as a workspace edit on the model they were computed for. */
function fixEdit(monaco: Monaco, model: editor.ITextModel, fixes: EslintFix[]): languages.WorkspaceEdit {
  const versionId = model.getVersionId();
  return {
    edits: fixes.map((fix) => ({
      resource: model.uri,
      versionId,
      textEdit: {
        range: monaco.Range.fromPositions(model.getPositionAt(fix.range[0]), model.getPositionAt(fix.range[1])),
        text: fix.text,
      },
    })),
  };
}

function disableEdit(monaco: Monaco, model: editor.ITextModel, line: number, ruleId: string): languages.WorkspaceEdit {
  const target = targetOf(model);
  const previous = line > 1 ? model.getLineContent(line - 1) : null;
  const comment = disableComment(model.getLineContent(line), previous, ruleId, target?.relPath ?? "");
  const range =
    comment.kind === "insert"
      ? new monaco.Range(line, 1, line, 1)
      : new monaco.Range(line - 1, 1, line - 1, model.getLineMaxColumn(line - 1));
  const text = comment.kind === "insert" ? comment.text + model.getEOL() : comment.text;
  return { edits: [{ resource: model.uri, versionId: model.getVersionId(), textEdit: { range, text } }] };
}

const FIX_ALL_COMMAND = "cf-eslint-fix-all-in-file";
const OPEN_DOCS_COMMAND = "cf-eslint-open-docs";

function install(monaco: Monaco): void {
  monaco.editor.onDidCreateModel((model: editor.ITextModel) => attach(monaco, model));
  for (const model of monaco.editor.getModels()) attach(monaco, model);

  monaco.editor.registerCommand(FIX_ALL_COMMAND, (_accessor: unknown, uri: string) => {
    const model = monaco.editor.getModel(monaco.Uri.parse(uri));
    if (model) void runEslintFixAll(model);
  });
  monaco.editor.registerCommand(OPEN_DOCS_COMMAND, (_accessor: unknown, url: string) => {
    void openExternalUrl(url).catch((e: unknown) => pushErrorToast(String(e)));
  });

  monaco.languages.registerCodeActionProvider(LANGUAGES, {
    provideCodeActions(model: editor.ITextModel, _range: unknown, context: languages.CodeActionContext) {
      const none = { actions: [], dispose() {} };
      const lint = lints.get(model);
      if (!lint || lint.version !== model.getVersionId()) return none;
      const ours = context.markers.filter((marker: editor.IMarkerData) => marker.source === "eslint");
      if (ours.length === 0) return none;
      const actions: languages.CodeAction[] = [];
      const seenRules = new Set<string>();
      for (const marker of ours) {
        const message: EslintMessage | undefined = lint.messages.find(
          (m) => m.message === marker.message && Math.max(m.line, 1) === marker.startLineNumber,
        );
        if (!message) continue;
        const rule = message.ruleId;
        if (message.fix) {
          actions.push({
            title: translate("eslint.fixThis", { rule: rule ?? "ESLint" }),
            kind: "quickfix",
            diagnostics: [marker],
            isPreferred: true,
            edit: fixEdit(monaco, model, [message.fix]),
          });
        }
        for (const suggestion of message.suggestions) {
          actions.push({ title: suggestion.desc, kind: "quickfix", diagnostics: [marker], edit: fixEdit(monaco, model, [suggestion.fix]) });
        }
        if (!rule || seenRules.has(rule)) continue;
        seenRules.add(rule);
        const ruleFixes = fixesForRule(lint.messages, rule);
        if (ruleFixes.length > 1) {
          actions.push({
            title: translate("eslint.fixRule", { rule, n: ruleFixes.length }),
            kind: "quickfix",
            diagnostics: [marker],
            edit: fixEdit(monaco, model, ruleFixes),
          });
        }
        actions.push({
          title: translate("eslint.disableLine", { rule }),
          kind: "quickfix",
          diagnostics: [marker],
          edit: disableEdit(monaco, model, marker.startLineNumber, rule),
        });
        const docs = lint.rules[rule]?.docsUrl;
        if (docs) {
          const title = translate("eslint.openDocs", { rule });
          actions.push({ title, kind: "quickfix", command: { id: OPEN_DOCS_COMMAND, title, arguments: [docs] } });
        }
      }
      if (lint.messages.some((m) => m.fix)) {
        const title = translate("eslint.fixAll");
        actions.push({ title, kind: "source.fixAll.eslint", command: { id: FIX_ALL_COMMAND, title, arguments: [model.uri.toString()] } });
      }
      return { actions, dispose() {} };
    },
  });
}

/**
 * Every fix ESLint can make, applied to the model as one undo step, touching only the lines it
 * changed (`lineEdits`, the same path a Prettier format takes). Answers what happened; nothing is
 * shown — the callers decide.
 */
export async function eslintFixAllInModel(
  model: editor.ITextModel,
): Promise<"fixed" | "unchanged" | "unavailable" | "stale" | { error: string }> {
  const target = targetOf(model);
  if (!target) return "unavailable";
  const text = model.getValue();
  const version = model.getAlternativeVersionId();
  let outcome;
  try {
    outcome = await eslintFix(target.repoPath, target.relPath, text);
  } catch (e) {
    return { error: String(e) };
  }
  if (outcome.kind === "unavailable" || outcome.kind === "ignored") return "unavailable";
  if (outcome.kind === "error") return { error: outcome.message };
  if (outcome.kind !== "fixed") return "unchanged";
  if (model.isDisposed() || model.getAlternativeVersionId() !== version) return "stale";
  if (outcome.text === text) return "unchanged";
  const edits = lineEdits(text, outcome.text, model.getEOL());
  model.pushStackElement();
  model.pushEditOperations([], edits.map((edit) => ({ range: edit.range, text: edit.text })), () => null);
  model.pushStackElement();
  return "fixed";
}

/** "Corregir todo con ESLint", from the lightbulb, the status line or the command list. */
export async function runEslintFixAll(model: editor.ITextModel): Promise<void> {
  const result = await eslintFixAllInModel(model);
  if (result === "fixed") pushSuccessToast(translate("eslint.fixed"));
  else if (result === "unchanged") pushInfoToast(translate("eslint.nothingToFix"));
  else if (result === "unavailable") pushWarningToast(translate("eslint.unavailable"));
  else if (typeof result === "object") pushErrorToast(translate("eslint.failed", { error: result.error }));
}

/**
 * "Corregir con ESLint al guardar": the fixes applied to the buffer right before a save writes it.
 * Silent and bounded — a save never waits more than [`SAVE_FIX_TIMEOUT_MS`] on ESLint, and a failure
 * leaves the buffer as typed (the squiggles already say what is wrong).
 */
export async function fixWithEslintBeforeSave(model: editor.ITextModel): Promise<void> {
  const store = useEslintStore.getState();
  await store.init();
  if (!useEslintStore.getState().fixOnSave) return;
  const target = targetOf(model);
  if (!target || useEslintStore.getState().unavailable[target.repoPath]) return;
  await Promise.race([
    eslintFixAllInModel(model).catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, SAVE_FIX_TIMEOUT_MS)),
  ]);
}

/**
 * Registers this pane's project and, once per Monaco instance, everything above. With an editor, it
 * also gets the `cf-eslint-fix-all` action the command list (`editor.eslintFixAll`) triggers.
 */
export function useEslint(
  editorInstance: editor.IStandaloneCodeEditor | null,
  monaco: Monaco | null,
  { repoPath, projectId }: { repoPath: string; projectId: string },
): void {
  useEffect(() => {
    if (!monaco) return;
    void useEslintStore.getState().init();
    projects.set(projectId, repoPath);
    activeProject = projectId;
    if (installedOn !== monaco) {
      installedOn = monaco;
      install(monaco);
    }
    // Models opened before this project was known were skipped: lint them now.
    for (const model of monaco.editor.getModels()) {
      const target = targetOf(model);
      if (target?.projectId === projectId && !lints.has(model)) schedule(monaco, model, 60);
    }
  }, [monaco, projectId, repoPath]);

  useEffect(() => {
    if (!editorInstance) return;
    const action: IDisposable = editorInstance.addAction({
      id: "cf-eslint-fix-all",
      label: translate("eslint.fixAll"),
      run: (ed) => {
        const model = ed.getModel();
        if (model) void runEslintFixAll(model);
      },
    });
    return () => action.dispose();
  }, [editorInstance]);
}
