import * as monaco from "monaco-editor";
import { loader } from "@monaco-editor/react";
import { setMonacoInstance } from "./monacoInstance";
import { useFontStore } from "../state/fontStore";
import { ALL_THEMES, monacoThemeName, tokenRulesFor, type CodeTheme } from "./codeThemes";
import { activeScheme, useThemeStore } from "../state/themeStore";
import { installGoToDefinition } from "./goToDefinition";
import { addMenuChordHandler } from "./menuChords";
import { installSnippets } from "./monacoSnippets";
import { installInlineCompletion } from "./inlineCompletion";
import { registerDbmlLanguage } from "./monacoDbml";
import { registerObjectScript } from "./monacoObjectScript";
import { registerCsvLanguages } from "./monacoCsv";
import { registerTomlLanguage } from "./monacoToml";
import { registerDotenvLanguage } from "./monacoDotenv";
import { registerPrismaLanguage } from "./monacoPrisma";
import { teachLangAttribute } from "./monacoSfc";
import { installIsolatedTsFallback } from "./tsWorkerFallback";
import { installEmmet } from "./monacoEmmet";
import { installJsonSchemas } from "./jsonSchemas";
import { installSearchEditor } from "./searchEditor";
import { installLinkedTags } from "./linkedTags";
// Subpaths go through the package's own `exports` map (`./*` → `./esm/vs/*.js`), so these are
// the mapped specifiers, not the on-disk paths.
import editorWorker from "monaco-editor/editor/editor.worker?worker";
import jsonWorker from "monaco-editor/language/json/json.worker?worker";
import cssWorker from "monaco-editor/language/css/css.worker?worker";
import htmlWorker from "monaco-editor/language/html/html.worker?worker";
import tsWorker from "monaco-editor/language/typescript/ts.worker?worker";

/** Imported for its side effects from `main.tsx`, before anything renders.
 *
 * Two things happen here, and both have to happen exactly once, at startup:
 *
 * 1. **Monaco is bundled, not fetched.** `@monaco-editor/react` defaults to pulling the editor
 *    from a CDN at runtime — which means the Editor, the diff views and conflict resolution all
 *    silently need an internet connection in what is otherwise an offline-capable desktop app.
 *    Handing `loader` our own bundled copy removes that dependency entirely.
 * 2. **Its language workers are wired up.** Bundled Monaco has no idea how to spawn its web
 *    workers; without this it falls back to running language services on the UI thread (or
 *    logging "You must define MonacoEnvironment.getWorkerUrl"), which is what makes a large file
 *    feel like it's chewing gum.
 */

declare global {
  interface Window {
    MonacoEnvironment?: monaco.Environment;
  }
}

/** Monaco's token rules want a bare hex (`ff79c6`); its `colors` map wants the `#`. */
function bare(hex: string): string {
  return hex.replace("#", "");
}

/**
 * A grey of the scheme's, leaned toward white on a dark scheme and black on a light one by `share`
 * — the glass's ink, as `index.css` leans the page's text tones while the window is see-through.
 * Anything but `#rrggbb` is handed back as it came.
 */
function glassInk(hex: string, mode: "light" | "dark", share: number): string {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return hex;
  const end = mode === "dark" ? 255 : 0;
  const channels = [1, 3, 5].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16);
    return Math.round(channel + share * (end - channel))
      .toString(16)
      .padStart(2, "0");
  });
  return `#${channels.join("")}`;
}

window.MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    switch (label) {
      case "json":
        return new jsonWorker();
      case "css":
      case "scss":
      case "less":
        return new cssWorker();
      case "html":
      case "handlebars":
      case "razor":
        return new htmlWorker();
      case "typescript":
      case "javascript":
        return new tsWorker();
      default:
        return new editorWorker();
    }
  },
};

loader.config({ monaco });
setMonacoInstance(monaco);

/**
 * Monaco's own keys the app takes back, for every editor in it.
 *
 * ⌘⇧Space (Ctrl+Shift+Space) is parameter hints in Monaco and dictation in this app
 * (`dictation.toggle`, global). Monaco answers it first and `preventDefault`s it, so dictation was
 * dead with the caret in any code — the one place a developer dictates a comment. Its default comes
 * off here; the action stays, assignable as `editor.parameterHints`, and still opens on its own when
 * a `(` is typed.
 *
 * On the first editor rather than at import: the keybinding service is created with the first
 * editor, and asking for it earlier would create it without the overrides that editor brings.
 */
let monacoKeysTaken = false;
monaco.editor.onDidCreateEditor(() => {
  if (monacoKeysTaken) return;
  monacoKeysTaken = true;
  monaco.editor.addKeybindingRules([
    {
      keybinding: monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Space,
      command: "-editor.action.triggerParameterHints",
    },
  ]);
});

// Every editor types into a `<textarea>`, on every platform: Monaco's EditContext path is off.
//
// Monaco defaults to the browser's EditContext API wherever one exists, and of the webviews this
// app runs in only WebView2 (Windows) has it — so there, and only there, the caret lives in a
// `div.native-edit-context` instead of the textarea WebKit always gets on macOS and Linux. Every
// "is the user typing?" check that looks for INPUT/TEXTAREA/contenteditable then takes a keystroke
// in the editor for one aimed at the page. React Flow's is one: its Space-to-pan listener sits on
// `window` for as long as Flujos is mounted, hidden or not, and on Windows it swallowed every space
// typed in every editor in the app — first noticed in the DBML schema editor. Set here, before any
// editor exists, through the same knob Monaco's standalone build sets its own defaults with
// (`glyphMargin`, `autoIndent`), so diff editors' inner editors are covered too.
monaco.editor.EditorOptions.editContext.defaultValue = false;

// Monaco's TypeScript worker type-checks each open file *in isolation*: no tsconfig, no
// node_modules, no sibling files. Every relative import therefore resolves to nothing and the
// editor paints red squiggles under `export * from "./types"` (TS2792) and every library import
// in the project — errors about a project it cannot see, not about the code. Syntax validation
// stays on, since that part it can actually judge. Real, project-aware diagnostics are what a
// language server is for; when one is wired up, this is the line that goes away.
const isolatedFileDiagnostics = { noSemanticValidation: true, noSyntaxValidation: false, noSuggestionDiagnostics: true };
monaco.typescript.typescriptDefaults.setDiagnosticsOptions(isolatedFileDiagnostics);
monaco.typescript.javascriptDefaults.setDiagnosticsOptions(isolatedFileDiagnostics);
// The rest of what the same worker says about types — hovers, completions, definitions, references,
// rename, signature help, quick fixes — answers only for files `tsserver` is not serving. Here, at
// startup, because Monaco reads the configuration exactly once: when the first TypeScript model
// activates the language. See `tsWorkerFallback`.
installIsolatedTsFallback(monaco);

// Every scheme is registered up front rather than on demand: `defineTheme` is cheap (it just
// stores a rule list), and having them all present means switching themes — or mounting an
// editor that already has one selected — can never race a definition that hasn't happened yet.
/** The ids registered so far, shipped schemes and combinations alike — see `ensureMonacoScheme`. */
const definedSchemes = new Set<string>();

function defineScheme(theme: CodeTheme) {
  definedSchemes.add(theme.id);
  const base = theme.mode === "dark" ? "vs-dark" : "vs";
  // Same rule list the code-snapshot renderer paints from — see `tokenRulesFor`. Only the
  // catch-all needs the extra `background`, which is a Monaco-only concern.
  const rules = tokenRulesFor(theme).map((rule) => ({
    token: rule.token,
    foreground: bare(rule.foreground),
    ...(rule.fontStyle ? { fontStyle: rule.fontStyle } : {}),
    ...(rule.token === "" ? { background: bare(theme.ui.bg) } : {}),
  }));
  const colors = {
    "editor.background": theme.ui.bg,
    "editor.foreground": theme.tokens.variable,
    "editorLineNumber.foreground": theme.ui.textMuted,
    "editorLineNumber.activeForeground": theme.ui.text,
    "editorCursor.foreground": theme.ui.text,
    "editor.lineHighlightBackground": theme.ui.surfaceRaised,
    // Alpha so the selection tints the code rather than hiding it.
    "editor.selectionBackground": `${theme.ui.border}cc`,
    "editor.inactiveSelectionBackground": `${theme.ui.border}80`,
    "editorIndentGuide.background1": theme.ui.border,
    "editorWhitespace.foreground": theme.ui.border,
    "editorWidget.background": theme.ui.surfaceRaised,
    "editorWidget.foreground": theme.ui.text,
    "editorWidget.border": theme.ui.border,
    "editorHoverWidget.background": theme.ui.surfaceRaised,
    "editorHoverWidget.foreground": theme.ui.text,
    "editorHoverWidget.border": theme.ui.border,
    "editorSuggestWidget.background": theme.ui.surfaceRaised,
    "editorSuggestWidget.foreground": theme.ui.text,
    "editorSuggestWidget.border": theme.ui.border,
    "input.background": theme.ui.surface,
    "input.foreground": theme.ui.text,
    "input.border": theme.ui.border,
    "dropdown.background": theme.ui.surface,
    "dropdown.foreground": theme.ui.text,
    "dropdown.border": theme.ui.border,
    "peekViewTitle.background": theme.ui.surfaceRaised,
    "peekViewEditor.background": theme.ui.bg,
    "peekViewEditorGutter.background": theme.ui.bg,
    "peekViewResult.background": theme.ui.surface,
    "editorGutter.background": theme.ui.bg,
    "diffEditor.insertedTextBackground": "#22c55e22",
    "diffEditor.removedTextBackground": "#ef444422",
    "scrollbarSlider.background": `${theme.ui.border}99`,
    "minimap.background": theme.ui.bg,
  };
  monaco.editor.defineTheme(monacoThemeName(theme.id), {
    base,
    // Inherit so anything the palette doesn't name (regex literals, embedded languages) still
    // gets a sensible color from Monaco's own base theme instead of falling back to plain text.
    inherit: true,
    rules,
    colors,
  });
  // The same scheme for a see-through window (`lib/windowGlass`): the editor's own grounds cleared,
  // so the sheet under it shows through as it does everywhere else in the window. What floats over
  // code keeps a ground — the suggest, hover and find widgets. The current line becomes a tint
  // rather than a solid bar across the glass.
  //
  // The sticky-scroll band is frosted by `index.css`, which paints it once on `.sticky-widget`; its
  // own colours are cleared here because Monaco paints them on the gutter, the lines box and every
  // line inside it (`background-color: inherit`) — a see-through colour stacks three deep, and the
  // solid surface it had read as a black (or white) bar across the glass, the line numbers of the
  // code under it showing through its clear gutter. No shadow under it or under the scrolled top
  // edge either: `scrollbar.shadow` is pure black on a dark base, a dark line on the glass.
  //
  // The catch-all rule keeps its opaque `background` all the same: Monaco copies `editor.background`
  // into the token theme's default background, whose colour map has no alpha — `#00000000` arrives
  // there as black — and the overview ruler falls back to that default when it has no colour of
  // its own. The rule wins over the copy (it comes later), and the ruler gets its own clear colour.
  //
  // The greys are leaned out the way the page's text is (`index.css`, "Ink over the glass"):
  // comments and line numbers, the quietest ink in an editor, sank into the desktop behind.
  const quiet = new Set(["comment", "comment.doc"]);
  monaco.editor.defineTheme(monacoThemeName(theme.id, true), {
    base,
    inherit: true,
    rules: rules.map((rule) =>
      quiet.has(rule.token) ? { ...rule, foreground: bare(glassInk(`#${rule.foreground}`, theme.mode, 0.4)) } : rule,
    ),
    colors: {
      ...colors,
      "editorLineNumber.foreground": glassInk(theme.ui.textMuted, theme.mode, 0.4),
      "editor.background": "#00000000",
      "editorGutter.background": "#00000000",
      "minimap.background": "#00000000",
      "editorOverviewRuler.background": "#00000000",
      "editor.lineHighlightBackground": `${theme.ui.surfaceRaised}99`,
      "editorStickyScroll.background": "#00000000",
      "editorStickyScrollGutter.background": "#00000000",
      "editorStickyScrollHover.background": `${theme.ui.surfaceRaised}99`,
      "editorStickyScroll.border": theme.ui.border,
      "editorStickyScroll.shadow": "#00000000",
      "scrollbar.shadow": "#00000000",
    },
  });
}

for (const theme of ALL_THEMES) defineScheme(theme);

/**
 * Registers a scheme Monaco does not know yet: a shipped one's surfaces with another's syntax
 * (`composeScheme`), which exist only once somebody picks them — registering every pairing up front
 * would be hundreds of themes nobody uses. Idempotent.
 */
export function ensureMonacoScheme(theme: CodeTheme) {
  if (!definedSchemes.has(theme.id)) defineScheme(theme);
}

// The combination in force is registered the moment it is picked, in the same store write that
// hands editors its name — listeners run inside `set`, before React renders with the new name.
ensureMonacoScheme(activeScheme(useThemeStore.getState()));
useThemeStore.subscribe((state) => ensureMonacoScheme(activeScheme(state)));

/**
 * Decorators get a token of their own, because Monaco's TypeScript grammar has none.
 *
 * `@Controller()` tokenizes as **`invalid`** followed by `type.identifier`: `@` is not in the
 * grammar's `symbols` set and no rule claims it, so it falls through to the catch-all every Monarch
 * grammar ends with. Themes paint `invalid` in whatever they reserve for broken syntax — red, in all
 * of ours — so a perfectly good NestJS or Angular file shows a red `@` against an amber name on
 * every decorator, in every theme. That is why this is fixed in the grammar rather than in a
 * palette: no colour choice can make "invalid" mean "decorator".
 *
 * The rule goes on the *front* of the shared `common` state so it beats the identifier rules, and it
 * is added to the very definition object Monaco is about to hand Monarch — language modules are
 * singletons, so mutating one is enough — with an explicit re-register for the case where the
 * language was already compiled by the time this runs.
 *
 * `annotation` is a token the palettes already colour (see `tokenRulesFor`), so nothing else has to
 * change. Strings and comments keep their tokens: both are separate tokenizer states, so `'@x'` and
 * `// @param` never reach this rule. Checked against monaco 0.56 with `editor.tokenize`.
 */
async function tokenizeDecorators() {
  for (const id of ["typescript", "javascript"]) {
    // `loader` is how Monaco itself fetches the grammar the first time the language is needed. It
    // is on the registry entry but not on its public type, hence the cast.
    const entry = monaco.languages
      .getLanguages()
      .find((language) => language.id === id) as
      | (monaco.languages.ILanguageExtensionPoint & {
          loader?: () => Promise<{ language?: monaco.languages.IMonarchLanguage }>;
        })
      | undefined;
    const language = (await entry?.loader?.())?.language;
    const common = (language?.tokenizer as { common?: unknown[] } | undefined)?.common;
    if (!language || !Array.isArray(common)) continue;
    // TypeScript and JavaScript share pieces of one definition, so the second pass would otherwise
    // insert a duplicate rule.
    if (common.some((rule) => Array.isArray(rule) && rule[1] === "annotation")) continue;
    common.unshift([/@[a-zA-Z_$][\w$]*/, "annotation"]);
    monaco.languages.setMonarchTokensProvider(id, language);
  }
}

void tokenizeDecorators();

/**
 * `<script lang="ts">` and `<style lang="scss">` coloured as what they say they are, for the `.vue`,
 * `.svelte` and `.astro` files `monacoLanguage` opens as HTML. The same move as the decorators above
 * — the grammar module is a singleton, mutated before (or re-registered after) Monaco compiles it —
 * and the rules themselves are in `monacoSfc`, where they can be tested without a Monaco.
 */
async function teachComponentBlocks() {
  const entry = monaco.languages
    .getLanguages()
    .find((language) => language.id === "html") as
    | (monaco.languages.ILanguageExtensionPoint & {
        loader?: () => Promise<{ language?: monaco.languages.IMonarchLanguage }>;
      })
    | undefined;
  const language = (await entry?.loader?.())?.language;
  if (language && teachLangAttribute(language)) monaco.languages.setMonarchTokensProvider("html", language);
}

void teachComponentBlocks();

export { monaco };

// ObjectScript, for `.cls` / `.mac` / `.int` / `.inc`. Registered *above* `installGoToDefinition`,
// which snapshots the language list at call time — a language registered after it gets no
// Ctrl/Cmd+click, which is exactly why `graphql` has none.
registerObjectScript();
// DBML, for `.dbml` files in the editor and for the Diagrams workspace's schema editor. Cheap:
// a Monarch grammar and four snippets, with no dependency on `@dbml/core`. See `monacoDbml.ts`.
registerDbmlLanguage();
// `.csv` / `.tsv` / `.psv`, one colour per column, one language per separator. Above the two
// installers for the same reason as the two lines above: a plain-text file got snippets and
// Ctrl/Cmd+click before it had a language of its own, and should keep both. See `monacoCsv.ts`.
registerCsvLanguages();
// `.toml`, which Monaco ships no grammar for. The id is registered here so the language list (and
// the two installers below) know it; the grammar itself loads the first time a TOML file opens.
registerTomlLanguage();
// `.env` and `.env.*`: `KEY=value` lines with their own colours. See `monacoDotenv.ts`.
registerDotenvLanguage();
// `.prisma`, the same way — and its colours can be switched off in Settings. See `monacoPrisma.ts`.
registerPrismaLanguage();
// Search results as a tab (`.code-search`), above the definition installer so ⌘/Ctrl+click on a
// result line is offered there too. See `searchEditor.ts`.
installSearchEditor(monaco);

// Ctrl/Cmd+click to jump to a definition. Registered here, once, because both halves of it (the
// definition provider and the editor opener) are global to Monaco rather than per-instance —
// see `installGoToDefinition`.
installGoToDefinition();

// The user's own snippets, offered in the completion dropdown of every language. Registered after
// `registerObjectScript` for the same reason as the line above — the language list is read here.
installSnippets();

// Ghost text from the model on this machine, in the three editors it is wanted in — see `SURFACES`
// in `useInlineCompletion`. Here rather than in `EditorPane` because it is not the code editor's
// feature any more: the DBML workbench and the database console get it too, and installing it from
// a pane means it is missing until that pane has been opened. The provider declines every model
// that is not one of the three, and declines all of them while the feature is off.
installInlineCompletion(monaco);

// Emmet, and linked editing of tags beyond HTML — VS Code built-ins, global to Monaco like the two
// above. Both answer nothing while their switch in Settings › Editor is off.
installEmmet(monaco);
installLinkedTags(monaco);

// SchemaStore's schemas (and each file's own `$schema`) for the editor's JSON files, fetched by the
// backend and cached — see `jsonSchemas.ts`. Answers nothing while its switch is off.
installJsonSchemas(monaco);

// The macOS menu's ⌘Z, ⌘⇧Z and ⌘A, on the editor that has the caret. The menu takes those chords
// before the page sees them, and a replayed keystroke cannot reach Monaco, which reads `keyCode` —
// see `menuChords.ts`. The find, replace and rename boxes are left to the replay: ⌘Z there undoes
// typing in the box, not in the file.
const MENU_COMMANDS = { undo: "undo", redo: "redo", selectAll: "editor.action.selectAll" } as const;
addMenuChordHandler((chord, target) => {
  if (chord === "closeWindow" || !(target instanceof HTMLElement) || target.closest(".monaco-inputbox")) return false;
  const editor = monaco.editor.getEditors().find((candidate) => candidate.getDomNode()?.contains(target));
  if (!editor) return false;
  editor.trigger("menu", MENU_COMMANDS[chord], null);
  return true;
});

/**
 * Options every embedded editor needs so its overlay widgets aren't clipped.
 *
 * Monaco renders the find widget, hovers and suggestions *inside* the editor's own DOM. Every
 * editor in this app sits in a pane that clips (`overflow-hidden` on the panel, plus the flex
 * columns above it), so those widgets get cut at the pane edge — and the part that gets cut is
 * the right-hand end, which is where the find widget keeps its close button.
 *
 * `fixedOverflowWidgets` moves them into a fixed-position container on `document.body`, outside
 * every clipping ancestor. Spread this into an editor's `options` rather than repeating the flag,
 * so a new editor can't quietly reintroduce the same bug.
 */
export const OVERFLOW_SAFE_OPTIONS = { fixedOverflowWidgets: true } as const;

/**
 * The face a code editor draws in: JetBrains Mono, the app's own mono (`--font-mono` in
 * `index.css`), so the code in an editor and the hashes, paths and keys around it are one face.
 *
 * A string for Monaco's `fontFamily` option rather than the CSS variable: Monaco measures glyphs by
 * the family name it is given, and `var(--font-mono)` is not a name. The tail is the same fallback
 * ladder the variable ends in. Deliberately *not* folded into `OVERFLOW_SAFE_OPTIONS` — that one is
 * about clipping, and an editor that wants another face (the notes editor draws prose in the UI
 * sans) must be able to take the overflow fix without this.
 */
export const CODE_FONT_FAMILY = '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';

/**
 * Monaco measures a font once, the first time an editor asks for it, and caches the widths per
 * family — while the bundled face is an `@font-face` that the webview only fetches once something
 * uses it. An editor that mounted before the file arrived measured the *fallback's* advance widths
 * and would draw its cursor and selections at those, over text drawn in the real face: a caret that
 * drifts a little further off with every column.
 *
 * So the face is asked for up front (regular and italic, which some themes use for comments), and
 * Monaco's cache is thrown away once, when the fonts have settled. `load` rather than only
 * `document.fonts.ready`, which resolves at once when nothing has requested the face yet — the
 * exact case this exists for. Guarded, because the test environment has no `FontFaceSet`.
 */
if (typeof document !== "undefined" && document.fonts) {
  void Promise.all([
    document.fonts.load('13px "JetBrains Mono Variable"'),
    document.fonts.load('italic 13px "JetBrains Mono Variable"'),
  ])
    .then(() => document.fonts.ready)
    .then(() => monaco.editor.remeasureFonts())
    .catch(() => {});
}

/**
 * The same, whenever a face is picked in Apariencia › Fuentes. `fontStore` only commits a face once
 * its file has loaded, so by the time this runs the new widths are the real ones; the notes editor
 * draws in the interface face, so a change of either one is a remeasure.
 */
useFontStore.subscribe((state, prev) => {
  if (state.codeFontId === prev.codeFontId && state.uiFontId === prev.uiFontId) return;
  try {
    monaco.editor.remeasureFonts();
  } catch {
    // No editor has ever mounted: nothing is cached yet.
  }
});
