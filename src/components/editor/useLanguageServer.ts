import { useEffect } from "react";
import type {
  CancellationToken,
  editor as MonacoEditorNS,
  IDisposable,
  IRange,
  languages,
  Position,
} from "monaco-editor";
import type { Monaco } from "@monaco-editor/react";
import { listDir } from "../../lib/tauri/commands";
import { onLspApplyEdit, onLspDiagnostics, onLspExited, onLspRefresh, onLspSlept } from "../../lib/tauri/events";
import { relPathFromModelUri } from "../../lib/editorModel";
import { onEditorReturn } from "../../lib/editorReturn";
import { LANGUAGE_SERVERS, NATIVE_TYPESCRIPT, lspLanguageOf, monacoLanguageOf } from "../../lib/lsp/servers";
import { TS_LANGUAGES } from "../../lib/tsserver";
import {
  askAll,
  askEach,
  capabilitiesOf,
  currentProjectId,
  currentRepoPath,
  forgetSession,
  languagesServedWith,
  lspKnows,
  nativeTypeScriptHolds,
  sessionsForLanguage,
  isAsleep,
  onSessionsChanged,
  onSlept,
  requestTo,
  sleep,
  startForProject,
  syncChange,
  syncClose,
  syncOpen,
  uriFor,
  wake,
} from "../../lib/lsp/client";
import {
  modelUriFor,
  relPathFromFileUri,
  toLspPosition,
  toLspRange,
  toMarkdown,
  toMonacoCompletionKind,
  toMonacoRange,
  toMonacoSeverity,
  toMonacoSymbolKind,
  toProblems,
  type LspCompletionItem,
  type LspCompletionList,
  type LspDiagnostic,
  type LspHover,
  type LspInlayHint,
  type LspLocation,
  type LspLocationLink,
  type LspRange,
  type LspSignatureHelp,
  type LspTextEdit,
  type LspWorkspaceEdit,
} from "../../lib/lsp/protocol";
import { planLspEdit } from "../../lib/workspaceEdit";
import {
  answerApplyEdit,
  diagnosticsAt,
  forgetDiagnostics,
  isBareCommand,
  rememberDiagnostics,
  runCodeAction,
  executeServerCommand,
  type LspCodeAction,
  type LspCommand,
} from "../../lib/lsp/codeActions";
import { lensActionFor, type LensAction } from "../../lib/lsp/lensCommands";
import { remapSemanticTokens, SEMANTIC_LEGEND, type ServerLegend } from "../../lib/lsp/semanticTokens";
import { useTerminalStore } from "../../state/terminalStore";
import { reportSoon, useProblemsStore } from "../../state/problemsStore";
import { applyRename } from "./renameFlow";

/**
 * Real language intelligence for everything that isn't TypeScript, from the project's own servers —
 * and for TypeScript too in a project on 7, whose compiler is a language server (see below).
 *
 * # Why this is not `useTypeScript`
 *
 * They answer the same question and they are deliberately two things. `useTypeScript` speaks
 * `tsserver`'s own protocol, which is not LSP and is a better fit for the two languages it covers:
 * it is the compiler the project already builds with, and it is wired into the npm install flow.
 * This one speaks LSP, which is the protocol every *other* language's server speaks. The catalogue
 * in `lib/lsp/servers.ts` records which languages each of them owns, and neither claims the other's.
 * TypeScript 7 is where they meet: it has no tsserver, so `useTypeScript` hands its executable to
 * `startNativeTypeScript` and the providers here answer for it.
 *
 * # Registered once, for the whole app
 *
 * Monaco's providers are global — registering per pane would mean two editor groups asking every
 * server twice and merging the two identical answers into one doubled completion list. So the
 * providers are installed at module scope behind a latch, exactly as `installGoToDefinition` is and
 * for the same reason, and the hook itself owns only what is genuinely per-project: which servers
 * are running, and which buffers they have been told about.
 *
 * # The buffer is what gets sent
 *
 * A server pointed at a path reads what is on disk. What the user is looking at is what they have
 * typed, so `client.ts` sends the text and keeps sending it — the difference between completions
 * that follow the cursor and completions that describe the file as it was last saved.
 */

/** Every language any server claims — the catalogue's and TypeScript 7's own. Providers register
 *  for all of them once, and each returns nothing when no session is running for the file in front
 *  of it. */
const CLAIMED_LANGUAGES = [
  ...new Set([...LANGUAGE_SERVERS, NATIVE_TYPESCRIPT].flatMap((server) => server.languages.map(monacoLanguageOf))),
];

let installed = false;

/**
 * The file a request is about, or `null`.
 *
 * `null` is the answer for a model in an API or database panel (a different URI scheme), for a file
 * in a project whose servers are not running, and for a language nothing claims — and in every one
 * of those the provider must say nothing rather than guess.
 */
function fileOf(model: MonacoEditorNS.ITextModel): { relPath: string; uri: string; language: string } | null {
  const projectId = currentProjectId();
  if (!projectId) return null;
  const relPath = relPathFromModelUri(model.uri, projectId);
  if (!relPath || !lspKnows(relPath)) return null;
  const uri = uriFor(relPath);
  if (!uri) return null;
  return { relPath, uri, language: lspLanguageOf(relPath, model.getLanguageId()) };
}

/** The `textDocument`/`position` pair that opens almost every LSP request. */
function at(uri: string, position: Position) {
  return { textDocument: { uri }, position: toLspPosition(position) };
}

/** A `Location`, a `LocationLink`, or an array of either — the three shapes `definition` answers in. */
function locationsOf(answer: unknown): { uri: string; range: LspRange }[] {
  const list = Array.isArray(answer) ? answer : answer ? [answer] : [];
  return list.flatMap((entry) => {
    const link = entry as LspLocationLink;
    if (link?.targetUri) return [{ uri: link.targetUri, range: link.targetSelectionRange ?? link.targetRange }];
    const location = entry as LspLocation;
    return location?.uri ? [{ uri: location.uri, range: location.range }] : [];
  });
}

function installProviders(monaco: Monaco): void {
  if (installed) return;
  installed = true;

  const toLocations = (answers: unknown[]): languages.Location[] => {
    const projectId = currentProjectId();
    const repoPath = currentRepoPath();
    if (!projectId || !repoPath) return [];
    return answers
      .flatMap(locationsOf)
      .flatMap((hit) => {
        const uri = modelUriFor(monaco, projectId, repoPath, hit.uri);
        return uri ? [{ uri, range: toMonacoRange(hit.range) }] : [];
      });
  };

  monaco.languages.registerCompletionItemProvider(CLAIMED_LANGUAGES, {
    /**
     * Hand-picked, and no longer including the space.
     *
     * It used to claim to be "the union of what the catalogue's servers ask for", which it could not
     * be: `LanguageServer` records no trigger characters, so there is no union to compute. What the
     * space actually did was fire a full `askAll` fan-out on every word boundary in every Rust, Go,
     * Python, C++ and Ruby buffer a server holds — Monaco wakes a provider whose list contains the
     * typed character (`suggestModel.js`), and its "this is a case for quick suggest instead" guard
     * passes precisely when the preceding character is not a word character. So it was both the
     * largest source of pointless requests here and a visible misbehaviour: the suggest widget
     * opening after every space, including in prose and comments.
     *
     * Tailwind is the one server that genuinely wants it, for class names inside an attribute. If
     * that is worth having back it belongs in a second provider scoped to Tailwind's own languages
     * and registered only while a tailwind session is running — not in the list every language pays.
     */
    triggerCharacters: [".", ":", ">", "-", '"', "'", "/", "@", "<", "#", "$", "("],
    provideCompletionItems: async (
      model: MonacoEditorNS.ITextModel,
      position: Position,
      _context: languages.CompletionContext,
      token: CancellationToken,
    ) => {
      const file = fileOf(model);
      if (!file) return { suggestions: [] };
      const answers = await askAll<LspCompletionList | LspCompletionItem[]>(
        file.language,
        "textDocument/completion",
        { ...at(file.uri, position), context: { triggerKind: 1 } },
      );
      // Monaco cancels this the moment the caret moves or the next keystroke supersedes the
      // request; converting an answer nobody will read is work for nothing. Same guard, same
      // reason, after every await below.
      if (token.isCancellationRequested) return { suggestions: [] };
      const word = model.getWordUntilPosition(position);
      const fallback: import("monaco-editor").IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      const suggestions = answers
        .flatMap((answer) => (Array.isArray(answer) ? answer : (answer?.items ?? [])))
        .map((item) => {
          const edit = item.textEdit as { range?: LspRange; replace?: LspRange; newText: string } | undefined;
          const range = edit?.range ?? edit?.replace;
          return {
            label: item.label,
            kind: toMonacoCompletionKind(monaco, item.kind),
            detail: item.detail,
            documentation: toMarkdown(item.documentation),
            // The server's own ordering is honoured rather than re-sorted: it is what puts the
            // members of the type you are on above every global sharing a prefix.
            sortText: item.sortText,
            filterText: item.filterText,
            preselect: item.preselect,
            insertText: edit?.newText ?? item.insertText ?? item.label,
            insertTextRules:
              item.insertTextFormat === 2
                ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
                : undefined,
            range: range ? toMonacoRange(range) : fallback,
            additionalTextEdits: item.additionalTextEdits?.map((extra) => ({
              range: toMonacoRange(extra.range),
              text: extra.newText,
            })),
            tags: item.deprecated ? [monaco.languages.CompletionItemTag.Deprecated] : undefined,
            // Round-tripped so `resolveCompletionItem` can hand it straight back.
            _lsp: item,
            _language: file.language,
          } as languages.CompletionItem & { _lsp: LspCompletionItem; _language: string };
        });
      return { suggestions };
    },
    /**
     * The second half of an expensive completion.
     *
     * Servers send a list without documentation and without the import edit that accepting an entry
     * would need — computing either for six hundred candidates is work nobody asked for. `resolve`
     * is where the one entry the user is actually looking at gets both.
     */
    resolveCompletionItem: async (item: languages.CompletionItem, token: CancellationToken) => {
      const carried = item as languages.CompletionItem & { _lsp?: LspCompletionItem; _language?: string };
      if (!carried._lsp || !carried._language) return item;
      const [resolved] = await askAll<LspCompletionItem>(
        carried._language,
        "completionItem/resolve",
        carried._lsp,
      );
      // Monaco cancels this the moment the caret moves or the next keystroke supersedes the
      // request; converting an answer nobody will read is work for nothing.
      if (token.isCancellationRequested) return item;
      if (!resolved) return item;
      return {
        ...item,
        detail: resolved.detail ?? item.detail,
        documentation: toMarkdown(resolved.documentation) ?? item.documentation,
        additionalTextEdits:
          resolved.additionalTextEdits?.map((extra) => ({
            range: toMonacoRange(extra.range),
            text: extra.newText,
          })) ?? item.additionalTextEdits,
      };
    },
  });

  monaco.languages.registerHoverProvider(CLAIMED_LANGUAGES, {
    provideHover: async (model: MonacoEditorNS.ITextModel, position: Position, token: CancellationToken) => {
      const file = fileOf(model);
      if (!file) return null;
      const answers = await askAll<LspHover>(file.language, "textDocument/hover", at(file.uri, position));
      // Monaco cancels this the moment the caret moves or the next keystroke supersedes the
      // request; converting an answer nobody will read is work for nothing.
      if (token.isCancellationRequested) return null;
      const contents = answers.flatMap((answer) => {
        const markdown = toMarkdown(answer?.contents);
        return markdown ? [markdown] : [];
      });
      if (contents.length === 0) return null;
      const range = answers.find((answer) => answer?.range)?.range;
      return { contents, range: range ? toMonacoRange(range) : undefined };
    },
  });

  /**
   * Go to definition, the real one.
   *
   * Registered alongside the ranked text search in `lib/goToDefinition`, not instead of it: that one
   * covers every language Monaco can open and this one covers the handful with a server installed.
   * Monaco merges both providers' answers and `gotoLocation.multipleDefinitions: "goto"` takes the
   * first, so the fallback stands down on its own when a compiler has spoken — see the guard it
   * grew for exactly this.
   */
  monaco.languages.registerDefinitionProvider(CLAIMED_LANGUAGES, {
    provideDefinition: async (model: MonacoEditorNS.ITextModel, position: Position, token: CancellationToken) => {
      const file = fileOf(model);
      if (!file) return null;
      const answers = await askAll<unknown>(file.language, "textDocument/definition", at(file.uri, position));
      // Monaco cancels this the moment the caret moves or the next keystroke supersedes the
      // request; converting an answer nobody will read is work for nothing.
      if (token.isCancellationRequested) return null;
      const locations = toLocations(answers);
      return locations.length > 0 ? locations : null;
    },
  });

  /**
   * Go to Implementations (⌘F12) and Go to Type Definition — declared in `client_capabilities` for
   * as long as this client has existed, and never asked for until now. Merged across servers the
   * way definition is, and asked only of the servers that said they answer them.
   */
  const locationsAt =
    (method: "textDocument/implementation" | "textDocument/typeDefinition", capability: string) =>
    async (model: MonacoEditorNS.ITextModel, position: Position, token: CancellationToken) => {
      const file = fileOf(model);
      if (!file) return null;
      const answers = await askAll<unknown>(file.language, method, at(file.uri, position), capability);
      if (token.isCancellationRequested) return null;
      const locations = toLocations(answers);
      return locations.length > 0 ? locations : null;
    };
  monaco.languages.registerImplementationProvider(CLAIMED_LANGUAGES, {
    provideImplementation: locationsAt("textDocument/implementation", "implementationProvider"),
  });
  monaco.languages.registerTypeDefinitionProvider(CLAIMED_LANGUAGES, {
    provideTypeDefinition: locationsAt("textDocument/typeDefinition", "typeDefinitionProvider"),
  });

  /**
   * Inlay hints, from every server that offers them — rust-analyzer's types and chained calls,
   * clangd's parameter names, gopls's (switched on in its catalogue entry). Whether any are drawn
   * is the Editor's switch (`editorDisplayStore`).
   *
   * Asked again when the servers change — one that has just started answered nothing for the
   * buffers already on screen — and when a server says its hints went stale
   * (`workspace/inlayHint/refresh`, which rust-analyzer sends once it has finished indexing).
   */
  const hintsChanged = new monaco.Emitter<void>();
  onSessionsChanged(() => hintsChanged.fire());
  void onLspRefresh((event) => {
    if (event.what === "inlayHint") hintsChanged.fire();
  });
  monaco.languages.registerInlayHintsProvider(CLAIMED_LANGUAGES, {
    onDidChangeInlayHints: hintsChanged.event,
    provideInlayHints: async (model: MonacoEditorNS.ITextModel, range: IRange, token: CancellationToken) => {
      const none = { hints: [], dispose: () => {} };
      const file = fileOf(model);
      if (!file) return none;
      const answers = await askAll<LspInlayHint[]>(
        file.language,
        "textDocument/inlayHint",
        { textDocument: { uri: file.uri }, range: toLspRange(range) },
        "inlayHintProvider",
      );
      if (token.isCancellationRequested) return none;
      const projectId = currentProjectId();
      const repoPath = currentRepoPath();
      const linkOf = (location: LspLocation | undefined) => {
        if (!location || !projectId || !repoPath) return undefined;
        const uri = modelUriFor(monaco, projectId, repoPath, location.uri);
        return uri ? { uri, range: toMonacoRange(location.range) } : undefined;
      };
      const hints = answers.flat().map(
        (hint): languages.InlayHint => ({
          label:
            typeof hint.label === "string"
              ? hint.label
              : hint.label.map((part) => ({
                  label: part.value,
                  tooltip: toMarkdown(part.tooltip),
                  location: linkOf(part.location),
                })),
          tooltip: toMarkdown(hint.tooltip),
          position: { lineNumber: hint.position.line + 1, column: hint.position.character + 1 },
          kind:
            hint.kind === 1
              ? monaco.languages.InlayHintKind.Type
              : hint.kind === 2
                ? monaco.languages.InlayHintKind.Parameter
                : undefined,
          textEdits: hint.textEdits?.map((edit) => ({ range: toMonacoRange(edit.range), text: edit.newText })),
          paddingLeft: hint.paddingLeft,
          paddingRight: hint.paddingRight,
        }),
      );
      return { hints, dispose: () => {} };
    },
  });

  monaco.languages.registerReferenceProvider(CLAIMED_LANGUAGES, {
    provideReferences: async (
      model: MonacoEditorNS.ITextModel,
      position: Position,
      context: languages.ReferenceContext,
      token: CancellationToken,
    ) => {
      const file = fileOf(model);
      if (!file) return [];
      const answers = await askAll<unknown>(
        file.language,
        "textDocument/references",
        { ...at(file.uri, position), context: { includeDeclaration: context.includeDeclaration } },
        "referencesProvider",
      );
      // Monaco cancels this the moment the caret moves or the next keystroke supersedes the
      // request; converting an answer nobody will read is work for nothing.
      if (token.isCancellationRequested) return [];
      return toLocations(answers);
    },
  });

  monaco.languages.registerSignatureHelpProvider(CLAIMED_LANGUAGES, {
    signatureHelpTriggerCharacters: ["(", ","],
    provideSignatureHelp: async (model: MonacoEditorNS.ITextModel, position: Position, token: CancellationToken) => {
      const file = fileOf(model);
      if (!file) return null;
      const [answer] = await askAll<LspSignatureHelp>(
        file.language,
        "textDocument/signatureHelp",
        at(file.uri, position),
      );
      // Monaco cancels this the moment the caret moves or the next keystroke supersedes the
      // request; converting an answer nobody will read is work for nothing.
      if (token.isCancellationRequested) return null;
      if (!answer?.signatures?.length) return null;
      return {
        value: {
          signatures: answer.signatures.map((signature) => ({
            label: signature.label,
            documentation: toMarkdown(signature.documentation),
            parameters: (signature.parameters ?? []).map((parameter) => ({
              // The offset form addresses a slice of the signature's own label, which is what
              // `labelOffsetSupport` in `client_capabilities` asked servers to use.
              label: parameter.label,
              documentation: toMarkdown(parameter.documentation),
            })),
          })),
          activeSignature: answer.activeSignature ?? 0,
          activeParameter: answer.activeParameter ?? 0,
        },
        dispose: () => {},
      };
    },
  });

  monaco.languages.registerDocumentSymbolProvider(CLAIMED_LANGUAGES, {
    provideDocumentSymbols: async (model: MonacoEditorNS.ITextModel, token: CancellationToken) => {
      const file = fileOf(model);
      if (!file) return [];
      const answers = await askAll<unknown[]>(file.language, "textDocument/documentSymbol", {
        textDocument: { uri: file.uri },
      });
      // Monaco cancels this the moment the caret moves or the next keystroke supersedes the
      // request; converting an answer nobody will read is work for nothing.
      if (token.isCancellationRequested) return [];
      type Hierarchical = {
        name: string;
        detail?: string;
        kind?: number;
        range: LspRange;
        selectionRange?: LspRange;
        children?: Hierarchical[];
      };
      const convert = (symbol: Hierarchical): languages.DocumentSymbol => ({
        name: symbol.name,
        detail: symbol.detail ?? "",
        kind: toMonacoSymbolKind(monaco, symbol.kind),
        tags: [],
        range: toMonacoRange(symbol.range),
        selectionRange: toMonacoRange(symbol.selectionRange ?? symbol.range),
        children: symbol.children?.map(convert),
      });
      return (answers.flat() as Hierarchical[]).filter((symbol) => symbol?.range).map(convert);
    },
  });

  installCapabilityScoped(monaco);
}

/**
 * Rename and formatting — the two providers Monaco does not merge — registered only for the
 * languages a running server actually declared them for, and re-registered whenever the set of
 * running servers changes.
 *
 * Hover, completion and references are merged from every provider, so one registered for a language
 * nothing serves costs a call that answers empty. These two are not: Monaco picks a single formatter
 * and takes the first rename that answers. Registered for everything in the catalogue, the LSP
 * formatter was *the* formatter for TypeScript, CSS and HTML — Tailwind claims those and formats
 * none of them — so ⇧⌥F formatted nothing; and a rename that no server could answer returned "no
 * edits", which stopped Monaco before it reached tsserver's.
 *
 * The providers added since follow the same rule for the same reason or a cheaper one: code actions,
 * semantic tokens, folding, selection ranges, colours, links and code lenses are each registered only
 * where a running server declared them — folding and semantic tokens are also "first provider wins"
 * in Monaco, and the rest would otherwise send a request per cursor move to servers that answer
 * nothing.
 */
let capabilityScopedInstalled = false;

function installCapabilityScoped(monaco: Monaco): void {
  if (capabilityScopedInstalled) return;
  capabilityScopedInstalled = true;

  /**
   * Rename across the project — the one feature whose absence was actively dangerous.
   *
   * Monaco's own rename is per-model, so renaming a symbol used in nine files renamed it in the one
   * on screen and left the other eight compiling against a name that no longer exists. This asks the
   * server, which knows all nine — and applies the answer itself (`renameFlow`): Monaco's standalone
   * bulk edit refuses any file without a model, which is every file that is not open.
   *
   * Only the first server that answers is used, deliberately. Two servers on one language (Pyright
   * and Ruff both hold Python) would each return a full edit set, and applying both would write
   * every change twice. No answer is `null`, never "no edits", so Monaco can still ask the next.
   */
  const renameProvider: languages.RenameProvider = {
    provideRenameEdits: async (model, position, newName, token) => {
      const file = fileOf(model);
      const repoPath = currentRepoPath();
      if (!file || !repoPath) return null;
      const [answer] = await askAll<LspWorkspaceEdit>(
        file.language,
        "textDocument/rename",
        { ...at(file.uri, position), newName },
        "renameProvider",
      );
      // The buffer moved while the server worked: its positions describe text that is gone.
      if (token.isCancellationRequested) return { edits: [] };
      if (!answer) return null;
      await applyRename(planLspEdit(answer, (uri) => relPathFromFileUri(repoPath, uri)), repoPath, newName);
      return { edits: [] };
    },
  };

  const formattingProvider: languages.DocumentFormattingEditProvider = {
    provideDocumentFormattingEdits: async (model, options, token) => {
      const file = fileOf(model);
      if (!file) return [];
      const [answer] = await askAll<LspTextEdit[]>(
        file.language,
        "textDocument/formatting",
        {
          textDocument: { uri: file.uri },
          options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces },
        },
        "documentFormattingProvider",
      );
      // Monaco cancels this the moment the caret moves or the next keystroke supersedes the
      // request; converting an answer nobody will read is work for nothing.
      if (token.isCancellationRequested) return [];
      return (answer ?? []).map((edit) => ({ range: toMonacoRange(edit.range), text: edit.newText }));
    },
  };

  const registered: Record<string, { languages: string; disposable: IDisposable } | null> = {};
  const scope = (slot: string, capability: string, register: (languages: string[]) => IDisposable) => {
    const languages = languagesServedWith(capability);
    const key = languages.join(",");
    if (registered[slot]?.languages === key) return;
    registered[slot]?.disposable.dispose();
    registered[slot] = languages.length > 0 ? { languages: key, disposable: register(languages) } : null;
  };
  const refresh = () => {
    scope("rename", "renameProvider", (ids) => monaco.languages.registerRenameProvider(ids, renameProvider));
    scope("format", "documentFormattingProvider", (ids) =>
      monaco.languages.registerDocumentFormattingEditProvider(ids, formattingProvider),
    );
    scope("codeAction", "codeActionProvider", (ids) =>
      monaco.languages.registerCodeActionProvider(ids, codeActionProvider, {
        providedCodeActionKinds: [
          "quickfix",
          "refactor",
          "refactor.extract",
          "refactor.inline",
          "refactor.rewrite",
          "source",
          "source.organizeImports",
          "source.fixAll",
        ],
      }),
    );
    scope("semanticTokens", "semanticTokensProvider", (ids) =>
      monaco.languages.registerDocumentSemanticTokensProvider(ids, semanticTokensProvider),
    );
    scope("folding", "foldingRangeProvider", (ids) => monaco.languages.registerFoldingRangeProvider(ids, foldingProvider));
    scope("selection", "selectionRangeProvider", (ids) =>
      monaco.languages.registerSelectionRangeProvider(ids, selectionRangeProvider),
    );
    scope("color", "colorProvider", (ids) => monaco.languages.registerColorProvider(ids, colorProvider));
    scope("links", "documentLinkProvider", (ids) => monaco.languages.registerLinkProvider(ids, linkProvider));
    scope("codeLens", "codeLensProvider", (ids) => monaco.languages.registerCodeLensProvider(ids, codeLensProvider));
  };
  installEditorFeatures(monaco);
  const codeActionProvider = codeActionProviderFor();
  const semanticTokensProvider = semanticTokensProviderFor(monaco);
  const foldingProvider = foldingProviderFor(monaco);
  const selectionRangeProvider = selectionRangeProviderFor();
  const colorProvider = colorProviderFor();
  const linkProvider = linkProviderFor(monaco);
  const codeLensProvider = codeLensProviderFor(monaco);
  refresh();
  onSessionsChanged(refresh);
}

/** The first running server for this file's language that declared `capability` — for the features
 *  whose answers cannot be merged (one server's tokens, one server's folding). */
function firstSessionWith(language: string, capability: string): string | null {
  return sessionsForLanguage(language).find((session) => Boolean(session.capabilities?.[capability]))?.id ?? null;
}

/**
 * Commands the providers below hand to Monaco, and the editor option semantic colouring needs.
 *
 * Registered with `monaco.editor.registerCommand` — global, where a code action's or a lens's click
 * is resolved (an editor-scoped `addCommand` is not found from a provider; see `usePackageJsonLens`).
 */
function installEditorFeatures(monaco: Monaco): void {
  monaco.editor.registerCommand("cf.lsp.codeAction", (_accessor: unknown, sessionId: string, item: LspCodeAction | LspCommand) => {
    void runCodeAction(sessionId, item);
  });
  monaco.editor.registerCommand("cf.lsp.executeCommand", (_accessor: unknown, sessionId: string, command: LspCommand) => {
    void executeServerCommand(sessionId, command);
  });
  monaco.editor.registerCommand(
    "cf.lsp.runInTerminal",
    (_accessor: unknown, action: Extract<LensAction, { kind: "cargo" }>) => {
      const projectId = currentProjectId();
      const repoPath = currentRepoPath();
      if (!projectId || !repoPath) return;
      void useTerminalStore.getState().runCommand(projectId, {
        cwd: action.cwd ?? repoPath,
        command: action.commandLine,
        // One terminal per runnable: running the same test again reuses it instead of opening a
        // new shell each click.
        reuseKey: `lsp-run:${action.label}`,
        title: action.label,
      });
    },
  );
  /**
   * Semantic colouring is off in Monaco's standalone build unless asked for: its themes report
   * `semanticHighlighting: false` and the editor defers to them (`semanticTokensConfig`). The option
   * lands in the editor's shared configuration, so any one editor turning it on turns it on for all;
   * every one created is told anyway, which costs nothing and survives a configuration reset.
   */
  const enable = (editor: MonacoEditorNS.ICodeEditor) =>
    editor.updateOptions({ "semanticHighlighting.enabled": true } as MonacoEditorNS.IEditorOptions);
  for (const editor of monaco.editor.getEditors()) enable(editor);
  monaco.editor.onDidCreateEditor(enable);
}

/**
 * Quick fixes, refactors and source actions — the light bulb.
 *
 * Asked of every server that offers them, each with the diagnostics *it* published (see
 * `lib/lsp/codeActions`), and every answer reaches Monaco as the `cf.lsp.codeAction` command: the
 * edit is applied by this editor, never by Monaco's model-only bulk edit.
 */
function codeActionProviderFor(): languages.CodeActionProvider {
  return {
    provideCodeActions: async (model, range, context, token) => {
      const none = { actions: [], dispose: () => {} };
      const file = fileOf(model);
      if (!file) return none;
      const lspRange = toLspRange(range);
      const only = context.only ? [context.only] : undefined;
      const targets = sessionsForLanguage(file.language).filter((session) => Boolean(session.capabilities?.codeActionProvider));
      const answers = await Promise.all(
        targets.map(async (session) => ({
          sessionId: session.id,
          items:
            (await requestTo<(LspCodeAction | LspCommand)[]>(session.id, "textDocument/codeAction", {
              textDocument: { uri: file.uri },
              range: lspRange,
              context: {
                diagnostics: diagnosticsAt(session.id, file.uri, lspRange),
                only,
                // Monaco's trigger and LSP's share their numbers: 1 invoked, 2 automatic.
                triggerKind: context.trigger,
              },
            })) ?? [],
        })),
      );
      if (token.isCancellationRequested) return none;
      const markers = context.markers ?? [];
      const actions = answers.flatMap(({ sessionId, items }) =>
        items.flatMap((item): languages.CodeAction[] => {
          if (!item?.title) return [];
          const command = { id: "cf.lsp.codeAction", title: item.title, arguments: [sessionId, item] };
          if (isBareCommand(item)) return [{ title: item.title, command }];
          const diagnostics = (item.diagnostics ?? []).flatMap((diagnostic) => {
            const marker = markers.find(
              (candidate) =>
                candidate.message === diagnostic.message &&
                candidate.startLineNumber === diagnostic.range.start.line + 1 &&
                candidate.startColumn === diagnostic.range.start.character + 1,
            );
            return marker ? [marker] : [];
          });
          return [
            {
              title: item.title,
              kind: item.kind,
              isPreferred: item.isPreferred,
              disabled: item.disabled?.reason,
              diagnostics: diagnostics.length > 0 ? diagnostics : undefined,
              command,
            },
          ];
        }),
      );
      return { actions, dispose: () => {} };
    },
  };
}

/**
 * Colours by what a name is — a type, a parameter, a macro — from the server's semantic tokens,
 * re-encoded into the editor's legend (`lib/lsp/semanticTokens`). One server per file: two servers'
 * tokens over the same text would fight token by token.
 */
function semanticTokensProviderFor(monaco: Monaco): languages.DocumentSemanticTokensProvider {
  const changed = new monaco.Emitter<void>();
  onSessionsChanged(() => changed.fire());
  void onLspRefresh((event) => {
    if (event.what === "semanticTokens") changed.fire();
  });
  return {
    onDidChange: changed.event,
    getLegend: () => SEMANTIC_LEGEND,
    provideDocumentSemanticTokens: async (model, _lastResultId, token) => {
      const file = fileOf(model);
      if (!file) return null;
      const sessionId = firstSessionWith(file.language, "semanticTokensProvider");
      if (!sessionId) return null;
      const provider = capabilitiesOf(sessionId)?.semanticTokensProvider as { legend?: ServerLegend; full?: unknown } | undefined;
      if (!provider?.legend || !provider.full) return null;
      const answer = await requestTo<{ data?: number[] }>(sessionId, "textDocument/semanticTokens/full", {
        textDocument: { uri: file.uri },
      });
      if (token.isCancellationRequested || !answer?.data) return null;
      return { data: remapSemanticTokens(answer.data, provider.legend) };
    },
    releaseDocumentSemanticTokens: () => {},
  };
}

/** Folding from the server — a Rust `impl`, a Python block, a Go import group — over the
 *  indentation guess Monaco makes when no provider answers. */
function foldingProviderFor(monaco: Monaco): languages.FoldingRangeProvider {
  return {
    provideFoldingRanges: async (model, _context, token) => {
      const file = fileOf(model);
      if (!file) return null;
      const sessionId = firstSessionWith(file.language, "foldingRangeProvider");
      if (!sessionId) return null;
      const answer = await requestTo<{ startLine: number; endLine: number; kind?: string }[]>(
        sessionId,
        "textDocument/foldingRange",
        { textDocument: { uri: file.uri } },
      );
      if (token.isCancellationRequested || !answer?.length) return null;
      return answer
        .filter((range) => range.endLine > range.startLine)
        .map((range) => ({
          start: range.startLine + 1,
          end: range.endLine + 1,
          kind: range.kind ? monaco.languages.FoldingRangeKind.fromValue(range.kind) : undefined,
        }));
    },
  };
}

/** Expand / shrink selection (⌃⇧→ / ⌃⇧←) by the language's own syntax: word, expression,
 *  statement, block, function. */
function selectionRangeProviderFor(): languages.SelectionRangeProvider {
  type LspSelectionRange = { range: LspRange; parent?: LspSelectionRange };
  return {
    provideSelectionRanges: async (model, positions, token) => {
      const file = fileOf(model);
      if (!file) return null;
      const [answer] = await askAll<LspSelectionRange[]>(
        file.language,
        "textDocument/selectionRange",
        { textDocument: { uri: file.uri }, positions: positions.map(toLspPosition) },
        "selectionRangeProvider",
      );
      if (token.isCancellationRequested || !answer) return null;
      return answer.map((chain) => {
        const ranges: languages.SelectionRange[] = [];
        for (let link: LspSelectionRange | undefined = chain; link; link = link.parent) {
          ranges.push({ range: toMonacoRange(link.range) });
        }
        return ranges;
      });
    },
  };
}

/** Colour swatches beside the colours the server recognises — Tailwind's class names, a CSS
 *  variable — and the picker's formats when one is clicked. */
function colorProviderFor(): languages.DocumentColorProvider {
  type LspColor = { red: number; green: number; blue: number; alpha: number };
  return {
    provideDocumentColors: async (model, token) => {
      const file = fileOf(model);
      if (!file) return [];
      const answers = await askAll<{ range: LspRange; color: LspColor }[]>(
        file.language,
        "textDocument/documentColor",
        { textDocument: { uri: file.uri } },
        "colorProvider",
      );
      if (token.isCancellationRequested) return [];
      return answers.flat().map((info) => ({ range: toMonacoRange(info.range), color: info.color }));
    },
    provideColorPresentations: async (model, info, token) => {
      const file = fileOf(model);
      if (!file) return [];
      const [answer] = await askAll<{ label: string; textEdit?: LspTextEdit; additionalTextEdits?: LspTextEdit[] }[]>(
        file.language,
        "textDocument/colorPresentation",
        { textDocument: { uri: file.uri }, color: info.color, range: toLspRange(info.range) },
        "colorProvider",
      );
      if (token.isCancellationRequested || !answer) return [];
      return answer.map((presentation) => ({
        label: presentation.label,
        textEdit: presentation.textEdit
          ? { range: toMonacoRange(presentation.textEdit.range), text: presentation.textEdit.newText }
          : undefined,
        additionalTextEdits: presentation.additionalTextEdits?.map((edit) => ({
          range: toMonacoRange(edit.range),
          text: edit.newText,
        })),
      }));
    },
  };
}

/**
 * Links the server finds in the code — a URL in a comment, a path in an `import`, a crate in
 * `Cargo.toml`. A `file://` target inside the repository becomes the file's own model address, which
 * the editor's opener knows how to open; one outside it is dropped (nothing here can open it).
 */
function linkProviderFor(monaco: Monaco): languages.LinkProvider {
  type LspLink = { range: LspRange; target?: string; tooltip?: string; data?: unknown };
  const urlOf = (target: string | undefined) => {
    if (!target) return undefined;
    if (!target.startsWith("file://")) return /^https?:\/\//.test(target) ? target : undefined;
    const projectId = currentProjectId();
    const repoPath = currentRepoPath();
    if (!projectId || !repoPath) return undefined;
    return modelUriFor(monaco, projectId, repoPath, target.replace(/#.*$/, "")) ?? undefined;
  };
  return {
    provideLinks: async (model, token) => {
      const file = fileOf(model);
      if (!file) return { links: [] };
      const answers = await askEach<LspLink[]>(
        file.language,
        "textDocument/documentLink",
        { textDocument: { uri: file.uri } },
        "documentLinkProvider",
      );
      if (token.isCancellationRequested) return { links: [] };
      const links = answers.flatMap(({ sessionId, answer }) =>
        answer.flatMap((link) => {
          const url = urlOf(link.target);
          // No target yet: resolved on hover, from the server that found it.
          if (!url && link.target) return [];
          return [
            {
              range: toMonacoRange(link.range),
              url,
              tooltip: link.tooltip,
              _lsp: link,
              _session: sessionId,
            } as languages.ILink & { _lsp: LspLink; _session: string },
          ];
        }),
      );
      return { links };
    },
    resolveLink: async (link) => {
      const carried = link as languages.ILink & { _lsp?: LspLink; _session?: string };
      if (carried.url || !carried._lsp || !carried._session) return link;
      const resolved = await requestTo<LspLink>(carried._session, "documentLink/resolve", carried._lsp);
      const url = urlOf(resolved?.target);
      return url ? { ...link, url } : null;
    },
  };
}

/**
 * Lenses the server draws over the code — rust-analyzer's "▶ Run" and "N implementations", gopls'
 * module actions. Each lens's command is mapped to something this editor can carry out
 * (`lib/lsp/lensCommands`), and a lens whose command cannot be is not drawn.
 */
function codeLensProviderFor(monaco: Monaco): languages.CodeLensProvider {
  type LspLens = { range: LspRange; command?: LspCommand; data?: unknown };
  const changed = new monaco.Emitter<languages.CodeLensProvider>();
  void onLspRefresh((event) => {
    if (event.what === "codeLens") changed.fire(provider);
  });
  onSessionsChanged(() => changed.fire(provider));

  const serverCommands = (sessionId: string): string[] => {
    const provider = capabilitiesOf(sessionId)?.executeCommandProvider as { commands?: string[] } | undefined;
    return provider?.commands ?? [];
  };
  const toMonaco = (sessionId: string, lens: LspLens): languages.Command | null => {
    const action = lensActionFor(lens.command, serverCommands(sessionId));
    if (!action || !lens.command) return null;
    const title = lens.command.title;
    switch (action.kind) {
      case "server":
        return { id: "cf.lsp.executeCommand", title, arguments: [sessionId, action.command] };
      case "cargo":
        return { id: "cf.lsp.runInTerminal", title, arguments: [action] };
      case "references": {
        const projectId = currentProjectId();
        const repoPath = currentRepoPath();
        if (!projectId || !repoPath) return null;
        const uri = modelUriFor(monaco, projectId, repoPath, action.uri);
        if (!uri) return null;
        const locations = action.locations.flatMap((location) => {
          const target = modelUriFor(monaco, projectId, repoPath, location.uri);
          return target ? [{ uri: target, range: toMonacoRange(location.range as LspRange) }] : [];
        });
        return {
          id: "editor.action.showReferences",
          title,
          arguments: [uri, { lineNumber: action.position.line + 1, column: action.position.character + 1 }, locations],
        };
      }
    }
  };

  const provider: languages.CodeLensProvider = {
    onDidChange: changed.event,
    provideCodeLenses: async (model, token) => {
      const none = { lenses: [], dispose: () => {} };
      const file = fileOf(model);
      if (!file) return none;
      const answers = await askEach<LspLens[]>(
        file.language,
        "textDocument/codeLens",
        { textDocument: { uri: file.uri } },
        "codeLensProvider",
      );
      if (token.isCancellationRequested) return none;
      const lenses = answers.flatMap(({ sessionId, answer }) =>
        answer.flatMap((lens) => {
          if (!lens?.range) return [];
          if (lens.command) {
            const command = toMonaco(sessionId, lens);
            return command ? [{ range: toMonacoRange(lens.range), command }] : [];
          }
          // Unresolved: kept only when the server can resolve it, and resolved below.
          const lensProvider = capabilitiesOf(sessionId)?.codeLensProvider as { resolveProvider?: boolean } | undefined;
          if (!lensProvider?.resolveProvider) return [];
          return [{ range: toMonacoRange(lens.range), _lsp: lens, _session: sessionId } as languages.CodeLens];
        }),
      );
      return { lenses, dispose: () => {} };
    },
    resolveCodeLens: async (_model, lens, token) => {
      const carried = lens as languages.CodeLens & { _lsp?: LspLens; _session?: string };
      if (lens.command || !carried._lsp || !carried._session) return lens;
      const resolved = await requestTo<LspLens>(carried._session, "codeLens/resolve", carried._lsp);
      if (token.isCancellationRequested || !resolved) return lens;
      const command = toMonaco(carried._session, resolved);
      // A command this editor cannot carry out: the lens resolves to nothing, never to a link that
      // does nothing when pressed.
      return { ...lens, command: command ?? { id: "", title: "" } };
    },
  };
  return provider;
}

/**
 * Every reference to the symbol at `position`, from the servers that declared references, as
 * repo-relative locations — for the results panel, which has to list files nobody has open (Monaco's
 * own peek can only preview a file that has a model). `null` when no server can answer for this file,
 * which is the caller's cue to say so rather than show an empty list as if there were none.
 */
export async function lspReferences(
  model: MonacoEditorNS.ITextModel,
  position: Position,
): Promise<{ path: string; range: import("monaco-editor").IRange }[] | null> {
  const file = fileOf(model);
  const repoPath = currentRepoPath();
  if (!file || !repoPath) return null;
  if (!sessionsForLanguage(file.language).some((session) => session.capabilities?.referencesProvider)) return null;
  const answers = await askAll<unknown>(
    file.language,
    "textDocument/references",
    { ...at(file.uri, position), context: { includeDeclaration: true } },
    "referencesProvider",
  );
  return answers.flatMap(locationsOf).flatMap((hit) => {
    const path = relPathFromFileUri(repoPath, hit.uri);
    return path ? [{ path, range: toMonacoRange(hit.range) }] : [];
  });
}

/** `lspReferences`' twin for implementations — "Find All Implementations" in the results panel. */
export async function lspImplementations(
  model: MonacoEditorNS.ITextModel,
  position: Position,
): Promise<{ path: string; range: import("monaco-editor").IRange }[] | null> {
  const file = fileOf(model);
  const repoPath = currentRepoPath();
  if (!file || !repoPath) return null;
  if (!sessionsForLanguage(file.language).some((session) => session.capabilities?.implementationProvider)) return null;
  const answers = await askAll<unknown>(
    file.language,
    "textDocument/implementation",
    at(file.uri, position),
    "implementationProvider",
  );
  return answers.flatMap(locationsOf).flatMap((hit) => {
    const path = relPathFromFileUri(repoPath, hit.uri);
    return path ? [{ path, range: toMonacoRange(hit.range) }] : [];
  });
}

/** Whether a running server answers `textDocument/implementation` for this model's file — what
 *  puts the implementation lenses on the server rather than on a text search. */
export function lspCanImplement(model: MonacoEditorNS.ITextModel): boolean {
  const file = fileOf(model);
  return (
    file !== null &&
    sessionsForLanguage(file.language).some((session) => Boolean(session.capabilities?.implementationProvider))
  );
}

/** `lspImplementations`' twin for definitions — how the implementation lenses resolve an
 *  `extends`/`implements` name. `null` when no server can answer for this file. */
export async function lspDefinitions(
  model: MonacoEditorNS.ITextModel,
  position: Position,
): Promise<{ path: string; range: import("monaco-editor").IRange }[] | null> {
  const file = fileOf(model);
  const repoPath = currentRepoPath();
  if (!file || !repoPath) return null;
  if (!sessionsForLanguage(file.language).some((session) => session.capabilities?.definitionProvider)) return null;
  const answers = await askAll<unknown>(file.language, "textDocument/definition", at(file.uri, position), "definitionProvider");
  return answers.flatMap(locationsOf).flatMap((hit) => {
    const path = relPathFromFileUri(repoPath, hit.uri);
    return path ? [{ path, range: toMonacoRange(hit.range) }] : [];
  });
}

/**
 * Every open buffer, told to the servers that claim it — not just the focused one.
 *
 * Driven off Monaco's model registry rather than off the active tab: a server told about one file
 * reports diagnostics for one file, and the whole point of a project-wide compiler is that opening
 * a second tab does not make the first one's errors disappear. The registry is a *superset* of the
 * open tabs — the diff views and Monaco's own scratch buffers are in it too — and what filters it is
 * `relPathFromModelUri` returning null for anything that is not one of this project's files. That
 * null check is load-bearing, not defensive.
 *
 * **Installed once, like the providers, and for the same reason.** This used to be a per-pane
 * effect with its own `perModel` map, so splitting the editor gave each pane its own
 * `onDidChangeContent` over the *same* global model registry: every keystroke serialised and sent
 * the whole buffer twice, three times with three panes. Monaco's registry is global, the project is
 * global (`currentProjectId`), and so is this.
 */
let syncInstalled = false;

function installDocumentSync(monaco: Monaco): void {
  if (syncInstalled) return;
  syncInstalled = true;

  const perModel = new Map<string, IDisposable>();

  /** While battery saving has the servers asleep: a one-shot per model that wakes them on its
   *  first edit. Opening a file wakes them too (`attach`). */
  const waking = new Map<string, IDisposable>();

  /** `opened`: a model just created — a file opened — which wakes sleeping servers; a sweep over
   *  the models already open does not, or the sleep's own announcement would undo it. */
  const attach = (model: MonacoEditorNS.ITextModel, opened = false) => {
    const projectId = currentProjectId();
    if (!projectId) return;
    const relPath = relPathFromModelUri(model.uri, projectId);
    if (!relPath || perModel.has(model.uri.toString())) return;
    if (isAsleep()) {
      if (opened) wake();
      return;
    }
    const language = lspLanguageOf(relPath, model.getLanguageId());
    if (sessionsForLanguage(language).length === 0) return;
    syncOpen(relPath, language, model.getValue());
    perModel.set(
      model.uri.toString(),
      model.onDidChangeContent(() => syncChange(relPath, model.getValue())),
    );
  };

  /** Every model the open project owns, offered to whatever is running now. Idempotent: `attach`
   *  returns early for anything already attached. */
  const sweep = () => {
    for (const model of monaco.editor.getModels()) attach(model);
  };

  // The servers went to sleep: nothing is attached any more, and the first edit to any model brings
  // them back — then `sweep` offers every model afresh, as on a first start.
  onSlept(() => {
    for (const listener of perModel.values()) listener.dispose();
    perModel.clear();
    for (const model of monaco.editor.getModels()) {
      const key = model.uri.toString();
      if (waking.has(key)) continue;
      waking.set(key, model.onDidChangeContent(() => wake()));
    }
  });
  onSessionsChanged(() => {
    if (isAsleep()) return;
    for (const listener of waking.values()) listener.dispose();
    waking.clear();
  });

  sweep();
  // Again once the servers are actually up. The first sweep runs in the same commit as the effect
  // that starts them, so at that moment `sessionsForLanguage` is empty for every model and the file
  // on screen would be the one file no server was ever told about — see `onSessionsChanged`.
  onSessionsChanged(sweep);
  monaco.editor.onDidCreateModel((model: MonacoEditorNS.ITextModel) => attach(model, true));
  monaco.editor.onWillDisposeModel((model: MonacoEditorNS.ITextModel) => {
    const key = model.uri.toString();
    perModel.get(key)?.dispose();
    perModel.delete(key);
    const projectId = currentProjectId();
    const relPath = projectId ? relPathFromModelUri(model.uri, projectId) : null;
    if (relPath) syncClose(relPath);
  });
}

/**
 * Diagnostics, which are the one LSP feature that arrives rather than being asked for.
 *
 * Owned per session, so the two servers a language may have (Pyright for types, Ruff for lint) each
 * replace their own markers instead of erasing the other's — and so Monaco's own syntax markers,
 * under a different owner again, are left alone. Latched for the same reason as the sync above:
 * one listener for the app, not one per editor group.
 */
let diagnosticsInstalled = false;

function installDiagnostics(monaco: Monaco): void {
  if (diagnosticsInstalled) return;
  diagnosticsInstalled = true;

  void onLspDiagnostics((event) => {
    const projectId = currentProjectId();
    const repoPath = currentRepoPath();
    if (!projectId || !repoPath) return;
    // Into the Problems panel first, and for every file — open or not. A server that checks the
    // whole workspace (rust-analyzer after `cargo check`, gopls per package) reports files nobody
    // has open, and those have no model below to carry a marker.
    rememberDiagnostics(event.session_id, event.uri, event.diagnostics as LspDiagnostic[]);
    const relPath = relPathFromFileUri(repoPath, event.uri);
    if (relPath) {
      reportSoon(
        `lsp:${event.session_id}`,
        relPath,
        toProblems(event.diagnostics as LspDiagnostic[], event.session_id.slice(projectId.length + 1)),
      );
    }
    const uri = modelUriFor(monaco, projectId, repoPath, event.uri);
    if (!uri) return;
    const model = monaco.editor.getModel(uri);
    if (!model) return;
    monaco.editor.setModelMarkers(
      model,
      `lsp:${event.session_id}`,
      (event.diagnostics as LspDiagnostic[]).map((diagnostic) => ({
        ...toMonacoRange(diagnostic.range),
        message: diagnostic.message,
        // The code is what makes an error searchable — `E0308` finds an answer, the sentence finds
        // a hundred pages of other people's code.
        code: diagnostic.code === undefined ? undefined : String(diagnostic.code),
        source: diagnostic.source,
        severity: toMonacoSeverity(monaco, diagnostic.severity),
        tags: diagnostic.tags?.includes(1) ? [monaco.MarkerTag.Unnecessary] : undefined,
      })),
    );
  });

  /**
   * Monaco's isolated worker checks the syntax of every TypeScript model (`tsWorkerFallback`), and
   * TypeScript 7's server reports the same syntax errors among its own — every one of them twice in
   * the hover. For a file that server holds it is the only voice, so the worker's markers are cleared
   * as they arrive. tsserver has no such overlap: it is asked for semantic diagnostics only. Monaco
   * fires this after the change, not inside it, so the clear does not recurse.
   */
  monaco.editor.onDidChangeMarkers((uris: readonly import("monaco-editor").Uri[]) => {
    for (const uri of uris) {
      if (!nativeTypeScriptHolds(uri)) continue;
      const model = monaco.editor.getModel(uri);
      if (!model) continue;
      for (const owner of TS_LANGUAGES) {
        if (monaco.editor.getModelMarkers({ resource: uri, owner }).length > 0) {
          monaco.editor.setModelMarkers(model, owner, []);
        }
      }
    }
  });

  void onLspSlept((event) => sleep(event.project_id));
  // An edit a server's command asked for (Pyright's organize imports, a gopls fix) — applied the way
  // a rename is, and answered so the server stops waiting.
  void onLspApplyEdit((event) => void answerApplyEdit(event));
  // Closed for going unused, and the user is back in the editor: started again before the first
  // hover goes unanswered, rather than on the first edit.
  onEditorReturn(() => {
    if (isAsleep()) wake();
  });
  void onLspExited((event) => {
    forgetSession(event.session_id);
    forgetDiagnostics(event.session_id);
    // A server that is gone vouches for nothing it said.
    useProblemsStore.getState().forget(`lsp:${event.session_id}`);
  });
}

interface Options {
  repoPath: string;
  projectId: string;
}

export function useLanguageServer(monaco: Monaco | null, { repoPath, projectId }: Options) {
  // Providers first, and independently of whether any server comes up: they answer nothing until
  // one does, which is exactly the behaviour a machine with none installed should have.
  useEffect(() => {
    if (!monaco) return;
    installProviders(monaco);
    installDocumentSync(monaco);
    installDiagnostics(monaco);
  }, [monaco]);

  /**
   * The servers for this repository, started from what is at its root.
   *
   * `listDir` rather than the full tree walk `listRepoFiles` does: every marker in the catalogue is
   * a root file (`Cargo.toml`, `go.mod`, `composer.json`), so one directory listing answers the
   * whole question, and it answers it without reading a repository's worth of paths on every open.
   */
  useEffect(() => {
    if (!monaco || !repoPath || !projectId) return;
    let alive = true;
    void listDir(repoPath)
      .then((entries) => {
        if (!alive) return;
        return startForProject(projectId, repoPath, entries.map((entry) => entry.name));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [monaco, repoPath, projectId]);

  // Deliberately no unmount cleanup. This hook runs once per editor *group*, so stopping the
  // servers here would mean closing a split killed the intelligence in the pane still open beside
  // it. Switching project is already handled where it belongs — `startForProject` stops the
  // previous project's servers before starting the new ones — and quitting is handled in `lib.rs`,
  // beside the other child processes `process::exit` would otherwise orphan.


}
