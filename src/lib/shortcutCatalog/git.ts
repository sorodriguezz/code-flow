import { defineShortcuts } from "../shortcutTypes";
import {
  createPrNow,
  newBranchNow,
  openRepoOnWebNow,
  stageAllNow,
  stashNow,
  stashPopNow,
  unstageAllNow,
} from "../../components/git/gitShortcutActions";

/**
 * The git area's commands — Git, Pipelines, the Reviewer, the code map and Environment. See
 * `lib/shortcuts.ts` for the core ones (⌃⇧G itself, fetch/pull/push, ⌘R in Graph and Changes) and
 * `lib/shortcutTypes.ts` for what each field means.
 *
 * The ⌃⇧G letters are global sequences in the shape the core's F/P/U already have: ⌃⇧G opens Changes
 * and lists the letters while it waits. On Windows the first key is Ctrl+Shift+G, which is `Mod` there.
 */
const gitLetter = (letter: string) => ({ mac: `Ctrl+Shift+G ${letter}`, win: `Mod+Shift+G ${letter}` });

export const GIT_SHORTCUTS = defineShortcuts([
  // ---------------------------------------------------------------- ⌃⇧G then a letter, anywhere
  {
    id: "git.stageAll",
    group: "git",
    scope: "global",
    label: { es: "Agregar todos los cambios (stage)", en: "Stage all changes" },
    defaultChord: gitLetter("A"),
    run: stageAllNow,
  },
  {
    id: "git.unstageAll",
    group: "git",
    scope: "global",
    label: { es: "Quitar todos los cambios del stage", en: "Unstage all changes" },
    defaultChord: gitLetter("Q"),
    run: unstageAllNow,
  },
  {
    id: "git.stash",
    group: "git",
    scope: "global",
    label: { es: "Guardar los cambios en stash", en: "Stash changes" },
    defaultChord: gitLetter("S"),
    run: stashNow,
  },
  {
    id: "git.stashPop",
    group: "git",
    scope: "global",
    label: { es: "Sacar el último stash (pop)", en: "Pop the latest stash" },
    defaultChord: gitLetter("O"),
    run: stashPopNow,
  },
  {
    // From the commit open in the graph when the graph is on screen and one is, HEAD otherwise.
    id: "git.newBranch",
    group: "git",
    scope: "global",
    label: { es: "Nueva rama", en: "New branch" },
    defaultChord: gitLetter("B"),
    run: newBranchNow,
  },
  {
    id: "git.createPr",
    group: "git",
    scope: "global",
    label: { es: "Crear pull request", en: "Create pull request" },
    defaultChord: gitLetter("R"),
    run: createPrNow,
  },
  {
    id: "git.openOnWeb",
    group: "git",
    scope: "global",
    label: { es: "Abrir el repositorio en la web", en: "Open the repository on the web" },
    defaultChord: gitLetter("W"),
    run: openRepoOnWebNow,
  },

  // ---------------------------------------------------------------- Changes
  {
    // ⌘Enter in the message box, as in VS Code. `git.changes.message` is the box's own scope.
    id: "git.commit",
    group: "git",
    scope: "git.changes.message",
    label: { es: "Commit", en: "Commit" },
    defaultChord: "Mod+Enter",
  },
  {
    id: "git.commitAndPush",
    group: "git",
    scope: "git.changes.message",
    label: { es: "Commit y push", en: "Commit and push" },
    defaultChord: "Mod+Shift+Enter",
  },
  {
    // Anywhere in Changes — the docked panel in the editor declares `git.changes` too.
    id: "git.generateMessage",
    group: "git",
    scope: "git.changes",
    label: { es: "Generar el mensaje de commit con IA", en: "Generate the commit message with AI" },
    defaultChord: "Mod+I",
  },
  {
    // The list of changed files, focused: Space, Enter and ⌘⌫ act on its selected row.
    id: "git.toggleStage",
    group: "git",
    scope: "git.changes.list",
    label: { es: "Agregar o quitar del stage el archivo seleccionado", en: "Stage or unstage the selected file" },
    defaultChord: "Space",
  },
  {
    id: "git.openFileDiff",
    group: "git",
    scope: "git.changes.list",
    label: { es: "Abrir el diff del archivo seleccionado", en: "Open the selected file's diff" },
    defaultChord: "Enter",
  },
  {
    // Asks first. ⌘⌫ is the Finder's "move to trash"; Delete is its Windows twin.
    id: "git.discardFile",
    group: "git",
    scope: "git.changes.list",
    label: { es: "Descartar los cambios del archivo seleccionado", en: "Discard the selected file's changes" },
    defaultChord: { mac: "Mod+Backspace", win: "Delete" },
  },
  {
    // The editor's «next change» key (`editor.nextChange`), here walking the hunks of the diff on
    // screen. In `git`, so the graph's diff pane has it too. A diff that is not on screen declines,
    // and the docked panel's ⌥F5 then reaches the editor's own.
    id: "git.nextHunk",
    group: "git",
    scope: "git",
    label: { es: "Fragmento siguiente del diff", en: "Next diff hunk" },
    defaultChord: "Alt+F5",
  },
  {
    id: "git.prevHunk",
    group: "git",
    scope: "git",
    label: { es: "Fragmento anterior del diff", en: "Previous diff hunk" },
    defaultChord: "Alt+Shift+F5",
  },

  // ---------------------------------------------------------------- Graph
  {
    // A bare letter, so only with the commit table focused (`git.graph.table`).
    id: "git.goToHead",
    group: "git",
    scope: "git.graph.table",
    label: { es: "Ir a HEAD en el grafo", en: "Go to HEAD in the graph" },
    defaultChord: "H",
  },
  {
    // The toolbar's «Deshacer última operación», which explains itself and asks before it runs.
    // Not with the caret in the filter box, where ⌘Z is the box's own undo.
    id: "git.undoLast",
    group: "git",
    scope: "git.graph",
    label: { es: "Deshacer la última operación de git", en: "Undo the last git operation" },
    defaultChord: "Mod+Z",
  },
  // The commit menu's verbs, on the commit open in the graph. Low use: in the palette and assignable.
  {
    id: "git.cherryPick",
    group: "git",
    scope: "git.graph",
    label: { es: "Cherry-pick del commit seleccionado", en: "Cherry-pick the selected commit" },
    defaultChord: null,
  },
  {
    id: "git.revert",
    group: "git",
    scope: "git.graph",
    label: { es: "Revertir el commit seleccionado", en: "Revert the selected commit" },
    defaultChord: null,
  },
  {
    id: "git.tag",
    group: "git",
    scope: "git.graph",
    label: { es: "Crear un tag en el commit seleccionado", en: "Tag the selected commit" },
    defaultChord: null,
  },
  {
    // Interactive, from the selected commit — the commit menu's «Rebase interactivo desde aquí».
    id: "git.rebase",
    group: "git",
    scope: "git.graph",
    label: { es: "Rebase interactivo desde el commit seleccionado", en: "Interactive rebase from the selected commit" },
    defaultChord: null,
  },
  {
    // The selected commit's branch into the checked-out one — the branch chip's «Merge de … en …».
    id: "git.merge",
    group: "git",
    scope: "git.graph",
    label: { es: "Merge de la rama del commit seleccionado", en: "Merge the selected commit's branch" },
    defaultChord: null,
  },

  // ---------------------------------------------------------------- Pipelines
  {
    id: "pipelines.refresh",
    group: "pipelines",
    scope: "pipelines",
    label: { es: "Actualizar las ejecuciones", en: "Refresh the runs" },
    defaultChord: "Mod+R",
  },
  {
    id: "pipelines.run",
    group: "pipelines",
    scope: "pipelines",
    label: { es: "Ejecutar pipeline", en: "Run pipeline" },
    defaultChord: "Mod+N",
  },
  {
    id: "pipelines.rerun",
    group: "pipelines",
    scope: "pipelines",
    label: { es: "Volver a ejecutar", en: "Re-run" },
    defaultChord: "Mod+Enter",
  },
  {
    id: "pipelines.rerunFailed",
    group: "pipelines",
    scope: "pipelines",
    label: { es: "Volver a ejecutar solo los jobs fallidos", en: "Re-run failed jobs only" },
    defaultChord: "Mod+Shift+Enter",
  },
  {
    id: "pipelines.firstError",
    group: "pipelines",
    scope: "pipelines",
    label: { es: "Ir al primer error del log", en: "Go to the first error in the log" },
    defaultChord: "F8",
  },
  {
    id: "pipelines.findInLog",
    group: "pipelines",
    scope: "pipelines",
    label: { es: "Buscar en el log", en: "Search the log" },
    defaultChord: "Mod+F",
  },
  {
    id: "pipelines.copyLog",
    group: "pipelines",
    scope: "pipelines",
    label: { es: "Copiar el log", en: "Copy the log" },
    defaultChord: "Mod+Shift+C",
  },

  // ---------------------------------------------------------------- Reviewer
  {
    id: "reviewer.run",
    group: "reviewer",
    scope: "reviewer",
    label: { es: "Ejecutar la revisión", en: "Run the review" },
    defaultChord: "Mod+Enter",
  },
  {
    id: "reviewer.stop",
    group: "reviewer",
    scope: "reviewer",
    label: { es: "Detener la revisión", en: "Stop the review" },
    defaultChord: "Escape",
  },
  {
    id: "reviewer.nextFinding",
    group: "reviewer",
    scope: "reviewer",
    label: { es: "Hallazgo siguiente", en: "Next finding" },
    defaultChord: "F8",
  },
  {
    id: "reviewer.prevFinding",
    group: "reviewer",
    scope: "reviewer",
    label: { es: "Hallazgo anterior", en: "Previous finding" },
    defaultChord: "Shift+F8",
  },
  {
    // Opens the finding's file at its line. Not on a button that Enter would press anyway.
    id: "reviewer.openFinding",
    group: "reviewer",
    scope: "reviewer",
    label: { es: "Abrir el hallazgo en el editor", en: "Open the finding in the editor" },
    defaultChord: "Enter",
  },
  {
    id: "reviewer.fixWithAi",
    group: "reviewer",
    scope: "reviewer",
    label: { es: "Corregir el hallazgo con IA", en: "Fix the finding with AI" },
    defaultChord: "Mod+I",
  },
  {
    id: "reviewer.exportReport",
    group: "reviewer",
    scope: "reviewer",
    label: { es: "Exportar el informe", en: "Export the report" },
    defaultChord: "Mod+Shift+S",
  },

  // ---------------------------------------------------------------- Map and Environment
  {
    id: "codemap.find",
    group: "codemap",
    scope: "codemap",
    label: { es: "Buscar en el mapa", en: "Search the map" },
    defaultChord: "Mod+F",
  },
  {
    id: "codemap.refresh",
    group: "codemap",
    scope: "codemap",
    label: { es: "Volver a leer el mapa", en: "Re-read the map" },
    defaultChord: "Mod+R",
  },
  {
    // VS Code's «Find All References». On the symbol whose row has the focus, or the file selected
    // on the map (its «importado por»).
    id: "codemap.usages",
    group: "codemap",
    scope: "codemap",
    label: { es: "Quién lo usa", en: "Who uses it" },
    defaultChord: "Shift+F12",
  },
  {
    id: "env.find",
    group: "codemap",
    scope: "env",
    label: { es: "Buscar variables", en: "Search variables" },
    defaultChord: "Mod+F",
  },
  {
    id: "env.refresh",
    group: "codemap",
    scope: "env",
    label: { es: "Volver a leer las variables", en: "Re-read the variables" },
    defaultChord: "Mod+R",
  },
  {
    // The places in the code that read the variable whose row has the focus.
    id: "env.usages",
    group: "codemap",
    scope: "env",
    label: { es: "Quién usa la variable", en: "Who uses the variable" },
    defaultChord: "Shift+F12",
  },
]);
