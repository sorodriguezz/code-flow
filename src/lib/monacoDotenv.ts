// Not `from "./monacoSetup"` — that module imports this one. See `monacoDbml.ts` for the same note.
import * as monaco from "monaco-editor";

/**
 * `.env`, `.env.local`, `.env.production`, `.env.example`… as a language of their own.
 *
 * They used to open as `ini` (only a bare `.env`) or as plain text (every `.env.<something>`, whose
 * "extension" is `local` or `production`). Neither says what the file is: `KEY=value` lines, `#`
 * comments, an optional `export`, quoted or bare values with `${VAR}` references in them. The
 * tokens below are the theme's ordinary ones, so the colours follow whatever theme is on.
 */

export const DOTENV_GRAMMAR: monaco.languages.IMonarchLanguage = {
  defaultToken: "",
  tokenizer: {
    root: [
      [/^\s*#.*$/, "comment"],
      [/^(\s*)(export)(\s+)/, ["", "keyword", ""]],
      [/^\s*[A-Za-z_][A-Za-z0-9_.-]*(?=\s*=)/, "variable"],
      [/=/, { token: "delimiter", next: "@value" }],
    ],
    value: [
      [/\s+#.*$/, { token: "comment", next: "@pop" }],
      [/"/, { token: "string", next: "@dquote" }],
      [/'/, { token: "string", next: "@squote" }],
      [/\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*/, "variable.predefined"],
      [/(?:true|false|yes|no|on|off)\b/, "keyword"],
      [/-?\d+(?:\.\d+)?\b/, "number"],
      [/[^\s"'#$]+/, "string"],
      [/$/, { token: "", next: "@pop" }],
    ],
    dquote: [
      [/\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*/, "variable.predefined"],
      [/\\./, "string.escape"],
      [/[^"\\$]+/, "string"],
      [/"/, { token: "string", next: "@popall" }],
      [/./, "string"],
    ],
    squote: [
      [/[^']+/, "string"],
      [/'/, { token: "string", next: "@popall" }],
    ],
  },
};

let registered = false;

export function registerDotenvLanguage(): void {
  if (registered) return;
  registered = true;
  monaco.languages.register({ id: "dotenv", extensions: [".env"], filenames: [".env"], aliases: ["dotenv", "Env"] });
  monaco.languages.setLanguageConfiguration("dotenv", {
    comments: { lineComment: "#" },
    autoClosingPairs: [
      { open: '"', close: '"' },
      { open: "'", close: "'" },
      { open: "{", close: "}" },
    ],
  });
  monaco.languages.setMonarchTokensProvider("dotenv", DOTENV_GRAMMAR);
}
