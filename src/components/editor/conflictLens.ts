import * as monaco from "monaco-editor";
import { MODEL_SCHEME, modelPathForId } from "../../lib/editorModel";
import { parseConflicts, type ConflictBlock, type ConflictChoice } from "../../lib/conflictMarkers";
import { conflictEdit } from "../../lib/conflictInline";
import { useConflictEditorStore } from "../../state/conflictEditorStore";
import { useConflictMarkerStore } from "../../state/conflictMarkerStore";
import { useRepoStore } from "../../state/repoStore";
import { translate, useLanguageStore } from "../../state/languageStore";
import "./conflictLens.css";

/**
 * Merge conflicts resolved where they are: in the open file.
 *
 * Every editor model is watched for git's markers. A file that has them gets its blocks tinted —
 * our side green, theirs blue, the marker lines a step stronger — and a lens over each block:
 * «Aceptar lo nuestro · Aceptar lo de ellos · Aceptar ambos · Comparar». Accepting is one edit on
 * the model (`conflictEdit`), on its undo stack like typing, so ⌘Z puts the block back. «Comparar»
 * opens the three-way editor that already exists, on the same file.
 *
 * Model decorations rather than an editor's: two groups showing the same file share its model, and
 * both get the tint. The scan is cheap when there is nothing to find — one regex search for an
 * opening marker, debounced behind typing — and only a file that has one is parsed whole.
 */

const ACCEPT = "cf.conflict.accept";
const COMPARE = "cf.conflict.compare";
const SCAN_MS = 200;

interface Tracked {
  blocks: ConflictBlock[];
  decorations: string[];
  timer: number;
}

const tracked = new Map<string, Tracked>();
const changed = new monaco.Emitter<monaco.languages.CodeLensProvider>();
let installed = false;

function sameBlocks(a: ConflictBlock[], b: ConflictBlock[]): boolean {
  return a.length === b.length && a.every((block, i) => block.startLine === b[i].startLine && block.endLine === b[i].endLine);
}

/** The repo-relative path of one of the editor's models — everything after its project segment. */
function relPathOf(uri: monaco.Uri): string | null {
  if (uri.scheme !== MODEL_SCHEME) return null;
  const raw = uri.path.replace(/^\/+/, "");
  const slash = raw.indexOf("/");
  return slash < 0 ? null : raw.slice(slash + 1) || null;
}

const OURS = "rgba(74, 222, 128, 0.55)";
const THEIRS = "rgba(96, 165, 250, 0.6)";

function decorationsFor(blocks: ConflictBlock[]): monaco.editor.IModelDeltaDecoration[] {
  const out: monaco.editor.IModelDeltaDecoration[] = [];
  const line = (n: number, className: string, ruler?: string) =>
    out.push({
      range: new monaco.Range(n, 1, n, 1),
      options: {
        isWholeLine: true,
        className,
        ...(ruler ? { overviewRuler: { color: ruler, position: monaco.editor.OverviewRulerLane.Full } } : {}),
      },
    });
  for (const block of blocks) {
    // 0-based in the block, 1-based on screen.
    const start = block.startLine + 1;
    line(start, "cf-conflict-head-ours", OURS);
    let n = start + 1;
    for (let i = 0; i < block.ours.length; i += 1) line(n++, "cf-conflict-ours", OURS);
    if (block.base !== null) {
      line(n++, "cf-conflict-base-head");
      for (let i = 0; i < block.base.length; i += 1) line(n++, "cf-conflict-base");
    }
    line(n++, "cf-conflict-sep");
    for (; n < block.endLine + 1; n += 1) line(n, "cf-conflict-theirs", THEIRS);
    line(block.endLine + 1, "cf-conflict-head-theirs", THEIRS);
  }
  return out;
}

function scan(model: monaco.editor.ITextModel) {
  const key = model.uri.toString();
  const entry = tracked.get(key);
  if (!entry || model.isDisposed()) return;
  // Nothing to parse unless an opening marker is there at all.
  const hasMarker = model.findMatches("^<{7}( |$)", false, true, true, null, false, 1).length > 0;
  const blocks = hasMarker ? parseConflicts(model.getValue()) : [];
  useConflictMarkerStore.getState().set(key, blocks.length);
  if (sameBlocks(blocks, entry.blocks) && blocks.length === 0) return;
  entry.decorations = model.deltaDecorations(entry.decorations, decorationsFor(blocks));
  const moved = !sameBlocks(blocks, entry.blocks);
  entry.blocks = blocks;
  if (moved) changed.fire(provider);
}

function watch(model: monaco.editor.ITextModel) {
  if (model.uri.scheme !== MODEL_SCHEME) return;
  const key = model.uri.toString();
  if (tracked.has(key)) return;
  const entry: Tracked = { blocks: [], decorations: [], timer: 0 };
  tracked.set(key, entry);
  model.onDidChangeContent(() => {
    window.clearTimeout(entry.timer);
    entry.timer = window.setTimeout(() => scan(model), SCAN_MS);
  });
  model.onWillDispose(() => {
    window.clearTimeout(entry.timer);
    tracked.delete(key);
    useConflictMarkerStore.getState().remove(key);
  });
  scan(model);
}

const provider: monaco.languages.CodeLensProvider = {
  onDidChange: changed.event,
  provideCodeLenses(model) {
    const entry = tracked.get(model.uri.toString());
    if (!entry || entry.blocks.length === 0) return { lenses: [], dispose: () => {} };
    const uri = model.uri.toString();
    const rel = relPathOf(model.uri);
    // «Comparar» only where git agrees the file is in conflict: the three-way editor reads the
    // index's stages, which a file with hand-typed markers does not have.
    const inConflict = !!rel && useRepoStore.getState().conflicts.some((c) => c.path === rel);
    const lenses: monaco.languages.CodeLens[] = [];
    for (const block of entry.blocks) {
      const range = new monaco.Range(block.startLine + 1, 1, block.startLine + 1, 1);
      const accept = (choice: ConflictChoice, title: string) =>
        lenses.push({ range, command: { id: ACCEPT, title, arguments: [uri, block.startLine, choice] } });
      accept("ours", translate("editor.conflictAcceptOurs"));
      accept("theirs", translate("editor.conflictAcceptTheirs"));
      accept("both-ours-first", translate("editor.conflictAcceptBoth"));
      if (inConflict) lenses.push({ range, command: { id: COMPARE, title: translate("editor.conflictCompare"), arguments: [uri] } });
    }
    return { lenses, dispose: () => {} };
  },
};

/** A file's model URI the way Monaco prints it — what `conflictMarkerStore` is keyed by. */
export function modelKey(projectId: string, relPath: string): string {
  return monaco.Uri.parse(modelPathForId(projectId, relPath)).toString();
}

/** Replaces the block that starts at `startLine` with one side, as a single undoable edit. */
export function acceptConflict(uri: string, startLine: number, choice: ConflictChoice): boolean {
  const model = monaco.editor.getModel(monaco.Uri.parse(uri));
  if (!model) return false;
  const block = parseConflicts(model.getValue()).find((b) => b.startLine === startLine);
  if (!block) return false;
  const edit = conflictEdit(model.getLineCount(), block, choice, model.getEOL());
  const endColumn = edit.endColumn === "end" ? model.getLineMaxColumn(edit.endLine) : edit.endColumn;
  model.pushStackElement();
  model.pushEditOperations(
    [],
    [{ range: new monaco.Range(edit.startLine, edit.startColumn, edit.endLine, endColumn), text: edit.text }],
    () => null,
  );
  model.pushStackElement();
  scan(model);
  return true;
}

/** Every block of a file resolved to one side, bottom first so the earlier blocks' lines hold. */
export function acceptAllConflicts(uri: string, choice: ConflictChoice): number {
  const model = monaco.editor.getModel(monaco.Uri.parse(uri));
  if (!model) return 0;
  const blocks = parseConflicts(model.getValue());
  for (const block of [...blocks].reverse()) acceptConflict(uri, block.startLine, choice);
  return blocks.length;
}

/** Installs the watcher, the lens provider and their commands once — Monaco's providers are global. */
export function installConflictLens(): void {
  if (installed) return;
  installed = true;
  monaco.editor.registerCommand(ACCEPT, (_accessor: unknown, uri: string, startLine: number, choice: ConflictChoice) => {
    acceptConflict(uri, startLine, choice);
  });
  monaco.editor.registerCommand(COMPARE, (_accessor: unknown, uri: string) => {
    const rel = relPathOf(monaco.Uri.parse(uri));
    if (rel) useConflictEditorStore.getState().open(rel);
  });
  monaco.languages.registerCodeLensProvider("*", provider);
  for (const model of monaco.editor.getModels()) watch(model);
  monaco.editor.onDidCreateModel(watch);
  // The titles are translated when drawn, and «Comparar» follows git's list of conflicted files.
  useLanguageStore.subscribe((state, previous) => {
    if (state.language !== previous.language) changed.fire(provider);
  });
  useRepoStore.subscribe((state, previous) => {
    if (state.conflicts !== previous.conflicts) changed.fire(provider);
  });
}
