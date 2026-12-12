/**
 * Completing file paths inside strings — what VS Code's Path Intellisense does — for the places no
 * language server already answers: `src` / `href` in HTML and JSX, `url(…)` and `@import` in CSS,
 * Markdown links and images, and the import-like strings of languages other than TypeScript
 * (`require_relative`, PHP's `include`, Lua's `dofile`, Rust's `include_str!`…).
 *
 * Pure: the editor hook (`usePathCompletion`) hands in the text before the caret and the file's
 * path, lists the folder this resolves to, and filters with `filterPathEntries`.
 */

export type PathContextKind = "attribute" | "css" | "markdown" | "import";

export interface PathContext {
  kind: PathContextKind;
  /** What is already typed of the path, up to the caret. */
  typed: string;
}

const ATTRIBUTE = /\b(?:src|href|srcset|poster|data|action|xlink:href)\s*=\s*\{?\s*["']([^"'\s]*)$/i;
const CSS_URL = /url\(\s*["']?([^"')\s]*)$/i;
const CSS_IMPORT = /@(?:import|use|forward)\s+["']([^"'\s]*)$/i;
const MARKDOWN = /!?\[[^\]]*\]\(\s*<?([^)\s>]*)$/;
const IMPORT =
  /(?:\brequire_relative|\brequire|\binclude_once|\binclude|\brequire_once|\bdofile|\bloadfile|\binclude_str!|\binclude_bytes!|\bsource|\bimport|\bfrom|\bload)\s*\(?\s*["']([^"'\s]*)$/;

/** Markup-ish languages, where a bare `assets/` is relative already; elsewhere a path starts with a dot. */
const MARKUP = new Set(["html", "vue", "svelte", "markdown", "mdx", "css", "scss", "less", "handlebars", "razor", "php", "twig", "liquid"]);

/** Never paths: a scheme, an anchor, a data or template URL. */
const NOT_A_PATH = /^(?:[a-z][\w+.-]*:|#|\{\{|\$\{|~)/i;

/**
 * Whether the caret, after `before` (the line's text up to it), is in a path worth completing.
 *
 * `language` is the model's language id. TypeScript and JavaScript only get the attribute form:
 * their imports are tsserver's, which completes them already.
 */
export function pathCompletionContext(before: string, language: string): PathContext | null {
  const js = language === "typescript" || language === "javascript";
  const tries: [PathContextKind, RegExp][] = [["attribute", ATTRIBUTE]];
  if (!js) {
    if (language === "css" || language === "scss" || language === "less" || MARKUP.has(language)) {
      tries.push(["css", CSS_URL], ["css", CSS_IMPORT]);
    }
    if (language === "markdown" || language === "mdx") tries.push(["markdown", MARKDOWN]);
    tries.push(["import", IMPORT]);
  }
  for (const [kind, pattern] of tries) {
    const match = pattern.exec(before);
    if (!match) continue;
    const typed = match[1];
    if (NOT_A_PATH.test(typed)) return null;
    // An import of a package (`require "json"`) is not a file; a relative one starts with a dot.
    const relative = typed.startsWith("./") || typed.startsWith("../") || typed === "." || typed === "..";
    if (kind === "import" && !relative) return null;
    if (kind !== "import" && !relative && !typed.startsWith("/") && !MARKUP.has(language) && !js) return null;
    return { kind, typed };
  }
  return null;
}

/**
 * The folder to list, relative to the repository (`""` for its root), and the part of the last
 * segment already typed. `null` when the path climbs out of the repository.
 *
 * `/x` is read from the repository's root — what a site served from it means by an absolute URL.
 */
export function resolvePathCompletion(filePath: string, typed: string): { dir: string; partial: string } | null {
  const cut = typed.lastIndexOf("/");
  const dirPart = cut < 0 ? "" : typed.slice(0, cut + 1);
  const partial = cut < 0 ? typed : typed.slice(cut + 1);
  const base = typed.startsWith("/") ? [] : filePath.split("/").slice(0, -1);
  const parts = [...base];
  for (const segment of dirPart.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return { dir: parts.join("/"), partial };
}

export interface PathEntry {
  name: string;
  isDir: boolean;
}

/** What to offer from a folder's listing: what starts with the typed part (case-insensitively),
 *  dotfiles only when a dot was typed, folders first and then by name. `.git` never. */
export function filterPathEntries(entries: PathEntry[], partial: string): PathEntry[] {
  const needle = partial.toLowerCase();
  return entries
    .filter((entry) => entry.name !== ".git")
    .filter((entry) => (entry.name.startsWith(".") ? partial.startsWith(".") : true))
    .filter((entry) => entry.name.toLowerCase().startsWith(needle))
    .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
}
