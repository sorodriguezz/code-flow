import { useEffect, useRef } from "react";
import type { editor as MonacoEditorNS, IDisposable, languages } from "monaco-editor";
import type { Monaco } from "@monaco-editor/react";
import { AUTO_CLOSE_TAG_FILES, autoCloseTagAt } from "../../lib/linkedTags";
import { filterPathEntries, pathCompletionContext, resolvePathCompletion } from "../../lib/pathCompletion";
import { listDir } from "../../lib/tauri/commands";
import type { TranslationKey } from "../../lib/i18n/translations";
import "./editorExtras.css";

/**
 * Three small things the editor does on top of Monaco, kept out of `EditorPane`:
 *
 * - `useAutoCloseTags`: typing the `>` of an opening JSX/TSX, Vue or Svelte tag writes its closing
 *   tag after the caret (`autoCloseTagAt` decides when).
 * - `useIndentRainbow`: each level of leading indentation tinted, on the visible lines only.
 * - `usePathCompletion`: file and folder names offered inside path strings (`pathCompletion`).
 */

export function useAutoCloseTags(editor: MonacoEditorNS.IStandaloneCodeEditor | null, monaco: Monaco | null) {
  useEffect(() => {
    if (!editor || !monaco) return;
    let busy = false;
    const sub = editor.onDidChangeModelContent((event) => {
      if (busy || event.isUndoing || event.isRedoing || event.isFlush) return;
      if (event.changes.length !== 1) return;
      const change = event.changes[0];
      if (change.text !== ">" || change.rangeLength !== 0) return;
      const model = editor.getModel();
      if (!model || !AUTO_CLOSE_TAG_FILES.test(model.uri.path)) return;
      const selections = editor.getSelections();
      if (!selections || selections.length !== 1 || !selections[0].isEmpty()) return;
      const offset = change.rangeOffset + 1;
      const name = autoCloseTagAt(model.getValue(), offset);
      if (!name) return;
      // After the change event, as its own edit: an edit made inside the listener would land in
      // the middle of the one being reported. Undo then takes the closing tag away first.
      queueMicrotask(() => {
        if (editor.getModel() !== model) return;
        const at = model.getPositionAt(offset);
        busy = true;
        editor.executeEdits("cf-auto-close-tag", [{ range: new monaco.Range(at.lineNumber, at.column, at.lineNumber, at.column), text: `</${name}>` }], [
          new monaco.Selection(at.lineNumber, at.column, at.lineNumber, at.column),
        ]);
        busy = false;
      });
    });
    return () => sub.dispose();
  }, [editor, monaco]);
}

/** The indentation levels of a line's leading whitespace, as `[startColumn, endColumn)` pairs
 *  (1-based, Monaco's columns), one per level of `size` spaces or per tab. */
export function indentLevels(line: string, size: number): [number, number][] {
  const out: [number, number][] = [];
  let column = 1;
  let i = 0;
  while (i < line.length && (line[i] === " " || line[i] === "\t")) {
    if (line[i] === "\t") {
      out.push([column, column + 1]);
      column += 1;
      i += 1;
      continue;
    }
    let run = 0;
    while (run < size && line[i + run] === " ") run += 1;
    if (run < size) break;
    out.push([column, column + size]);
    column += size;
    i += size;
  }
  return out;
}

export function useIndentRainbow(editor: MonacoEditorNS.IStandaloneCodeEditor | null, monaco: Monaco | null, enabled: boolean) {
  useEffect(() => {
    if (!editor || !monaco || !enabled) return;
    const collection = editor.createDecorationsCollection();
    let frame = 0;
    const draw = () => {
      frame = 0;
      const model = editor.getModel();
      if (!model) {
        collection.clear();
        return;
      }
      const size = Math.max(1, model.getOptions().indentSize || model.getOptions().tabSize || 2);
      const decorations: MonacoEditorNS.IModelDeltaDecoration[] = [];
      // Only what is on screen: a scroll redraws it, and a 20 000-line file costs what 60 lines do.
      for (const range of editor.getVisibleRanges()) {
        for (let line = range.startLineNumber; line <= range.endLineNumber; line++) {
          const text = model.getLineContent(line);
          indentLevels(text, size).forEach(([start, end], level) => {
            decorations.push({ range: new monaco.Range(line, start, line, end), options: { inlineClassName: `cf-indent-${level % 4}` } });
          });
        }
      }
      collection.set(decorations);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    draw();
    const subs: IDisposable[] = [
      editor.onDidScrollChange(schedule),
      editor.onDidChangeModelContent(schedule),
      editor.onDidChangeModel(schedule),
      editor.onDidLayoutChange(schedule),
    ];
    return () => {
      cancelAnimationFrame(frame);
      for (const sub of subs) sub.dispose();
      collection.clear();
    };
  }, [editor, monaco, enabled]);
}

const PATH_LANGUAGES = [
  "html", "vue", "svelte", "markdown", "mdx", "css", "scss", "less", "javascript", "typescript",
  "php", "ruby", "lua", "rust", "shell", "python", "handlebars", "razor", "twig", "liquid",
];

export function usePathCompletion(
  editor: MonacoEditorNS.IStandaloneCodeEditor | null,
  monaco: Monaco | null,
  { repoPath, activePath, t }: { repoPath: string; activePath: string | null; t: (key: TranslationKey) => string },
) {
  const opts = useRef({ repoPath, activePath, t });
  opts.current = { repoPath, activePath, t };
  useEffect(() => {
    if (!editor || !monaco) return;
    const provider: languages.CompletionItemProvider = {
      triggerCharacters: ["/", ".", '"', "'", "("],
      provideCompletionItems: async (model, position) => {
        // Registered once per pane for every language here; answered only by the pane showing it.
        const { repoPath: repo, activePath: path, t: tr } = opts.current;
        if (model !== editor.getModel() || !path) return { suggestions: [] };
        const before = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
        const context = pathCompletionContext(before, model.getLanguageId());
        if (!context) return { suggestions: [] };
        const target = resolvePathCompletion(path, context.typed);
        if (!target) return { suggestions: [] };
        const entries = await listDir(repo, target.dir || undefined).catch(() => []);
        const range = new monaco.Range(position.lineNumber, position.column - target.partial.length, position.lineNumber, position.column);
        const list = filterPathEntries(
          entries.map((entry) => ({ name: entry.name, isDir: entry.is_dir })),
          target.partial,
        );
        return {
          suggestions: list.map((entry, i) => ({
            label: entry.isDir ? `${entry.name}/` : entry.name,
            kind: entry.isDir ? monaco.languages.CompletionItemKind.Folder : monaco.languages.CompletionItemKind.File,
            detail: tr(entry.isDir ? "pathComplete.folder" : "pathComplete.file"),
            insertText: entry.isDir ? `${entry.name}/` : entry.name,
            range,
            sortText: String(i).padStart(4, "0"),
            // A folder keeps the list open on what is inside it.
            command: entry.isDir ? { id: "editor.action.triggerSuggest", title: "" } : undefined,
          })),
        };
      },
    };
    const sub = monaco.languages.registerCompletionItemProvider(PATH_LANGUAGES, provider);
    return () => sub.dispose();
  }, [editor, monaco]);
}
