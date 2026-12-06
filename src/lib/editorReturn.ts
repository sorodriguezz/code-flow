import { useUiStore } from "../state/uiStore";
import { saving } from "../state/powerSaveStore";

/**
 * Tells whoever closed something while the editor went unused that the user is back in it.
 *
 * The language servers and tsserver are closed after a long stretch without a question
 * (`lsp.rs`, `tsserver.rs`) — they are the largest memory this app holds for a project nobody is
 * looking at. An edit or a file opened starts them again on its own; this covers the rest of
 * "coming back": the Editor chosen in the rail, the window focused with the Editor on it, and a
 * press or a key inside any code editor, whichever window it is in.
 *
 * Not with battery saving at Máximo. There the servers are closed after five minutes on purpose,
 * and only typing or opening a file brings them back — a click to read must not undo it.
 */
const listeners = new Set<() => void>();
let installed = false;

function back(): void {
  if (saving(3) || document.visibilityState !== "visible") return;
  for (const listener of [...listeners]) listener();
}

function install(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const onEditor = () => useUiStore.getState().activeView === "editor";
  useUiStore.subscribe((state, before) => {
    if (state.activeView !== before.activeView && onEditor()) back();
  });
  window.addEventListener("focus", () => {
    if (onEditor()) back();
  });
  // Anywhere in the Editor — its Problems panel asks the servers too — and in a code editor
  // wherever one is shown.
  const inCode = (event: Event) => {
    const target = event.target;
    if (onEditor() || (target instanceof Element && target.closest(".monaco-editor"))) back();
  };
  document.addEventListener("pointerdown", inCode, true);
  document.addEventListener("keydown", inCode, true);
}

/** `listener` runs each time the user comes back to the editor. Cheap to be called often: it is
 *  expected to return at once when it has nothing asleep. */
export function onEditorReturn(listener: () => void): void {
  install();
  listeners.add(listener);
}
