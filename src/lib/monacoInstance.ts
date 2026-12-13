import type * as Monaco from "monaco-editor";

/**
 * The Monaco namespace, once the editor has loaded — `null` until then.
 *
 * Code on the boot path (the shortcut dispatcher, every window's entry) needs to ask "is the focus in
 * an editor?" without importing `@monaco-editor/react`: a static import of it from anything an entry
 * reaches puts the 4.5 MB editor chunk in that entry's modulepreloads, and the build refuses it
 * (`assert-no-chunk-cycles`). `monacoSetup` fills this in when the editor is first opened; until then
 * no editor exists, so `null` is the right answer.
 */
let instance: typeof Monaco | null = null;

export function setMonacoInstance(monaco: typeof Monaco): void {
  instance = monaco;
}

export function getMonacoInstance(): typeof Monaco | null {
  return instance;
}
