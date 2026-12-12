import { invoke } from "./tauri/invoke";
import type { Problem } from "../state/problemsStore";

/**
 * The repository's own ESLint — the pure half, and the calls to the backend.
 *
 * `eslint.rs` keeps one Node process per repository that has ESLint in its `node_modules` and lints
 * the editor's buffer through it (never a bundled ESLint: the project's config, plugins and version
 * are what decide). Everything here is plain data in and out, so it can be tested without Monaco:
 * the messages as squiggles and as Problems, a fix as offset edits, a rule switched off for a line.
 */

/** The files ESLint is asked about. Anything else never reaches the daemon. */
const ESLINT_EXTENSIONS = new Set(["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts", "vue", "svelte", "astro"]);

export function eslintCanLint(path: string): boolean {
  const name = path.split(/[\\/]/).pop() ?? path;
  const dot = name.lastIndexOf(".");
  // `.d.ts` is declarations: no config lints them and the answer would only be noise.
  if (/\.d\.[mc]?ts$/i.test(name)) return false;
  return dot > 0 && ESLINT_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/** A replacement of `range` — UTF-16 offsets into the linted text, Monaco's own unit. */
export interface EslintFix {
  range: [number, number];
  text: string;
}

export interface EslintMessage {
  ruleId: string | null;
  /** 1 warning, 2 error. */
  severity: number;
  message: string;
  line: number;
  column: number;
  endLine: number | null;
  endColumn: number | null;
  fatal: boolean;
  fix: EslintFix | null;
  suggestions: { desc: string; fix: EslintFix }[];
}

export interface EslintRuleMeta {
  docsUrl: string | null;
  fixable: boolean;
}

export type EslintOutcome =
  | { kind: "linted"; messages: EslintMessage[]; rules: Record<string, EslintRuleMeta> }
  | { kind: "fixed"; text: string }
  | { kind: "unavailable" }
  | { kind: "ignored" }
  | { kind: "skipped" }
  | { kind: "error"; message: string };

export const eslintLint = (repoPath: string, relPath: string, text: string) =>
  invoke<EslintOutcome>("eslint_lint", { repoPath, relPath, text });

export const eslintFix = (repoPath: string, relPath: string, text: string) =>
  invoke<EslintOutcome>("eslint_fix", { repoPath, relPath, text });

/** A squiggle, in Monaco's shape but with the severity as a word — the hook maps it to the enum. */
export interface EslintMarker {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
  message: string;
  severity: "error" | "warning";
  source: "eslint";
  /** The rule, linked to its documentation when the plugin says where that is. */
  code?: string | { value: string; target: string };
}

/** What the markers need to know about the text they are drawn on. */
export interface LineSource {
  getLineCount(): number;
  getLineMaxColumn(line: number): number;
}

function clampLine(line: number, text: LineSource): number {
  return Math.min(Math.max(line, 1), text.getLineCount());
}

/**
 * ESLint's messages as squiggles. A message with no end (a parse error, some plugins) underlines to
 * the end of its line rather than nothing — a zero-width marker is drawn as nothing at all.
 */
export function toMarkers(
  messages: EslintMessage[],
  rules: Record<string, EslintRuleMeta>,
  text: LineSource,
): EslintMarker[] {
  return messages.map((m) => {
    const startLineNumber = clampLine(m.line, text);
    const startColumn = Math.min(Math.max(m.column, 1), text.getLineMaxColumn(startLineNumber));
    let endLineNumber = m.endLine === null ? startLineNumber : clampLine(m.endLine, text);
    let endColumn = m.endColumn === null ? text.getLineMaxColumn(endLineNumber) : m.endColumn;
    if (endLineNumber < startLineNumber || (endLineNumber === startLineNumber && endColumn <= startColumn)) {
      endLineNumber = startLineNumber;
      endColumn = Math.max(startColumn + 1, text.getLineMaxColumn(startLineNumber));
    }
    const docs = m.ruleId ? rules[m.ruleId]?.docsUrl : null;
    return {
      startLineNumber,
      startColumn,
      endLineNumber,
      endColumn,
      message: m.message,
      severity: m.severity >= 2 || m.fatal ? "error" : "warning",
      source: "eslint",
      ...(m.ruleId ? { code: docs ? { value: m.ruleId, target: docs } : m.ruleId } : {}),
    };
  });
}

/** The same messages for the Problems panel. */
export function toProblems(messages: EslintMessage[]): Problem[] {
  return messages.map((m) => ({
    line: m.line,
    column: m.column,
    endLine: m.endLine ?? m.line,
    endColumn: m.endColumn ?? m.column,
    severity: m.severity >= 2 || m.fatal ? "error" : "warning",
    message: m.message,
    ...(m.ruleId ? { code: m.ruleId } : {}),
    source: "eslint",
  }));
}

export interface EslintCounts {
  errors: number;
  warnings: number;
  /** How many messages carry a fix ESLint can apply by itself. */
  fixable: number;
}

export function countMessages(messages: EslintMessage[]): EslintCounts {
  let errors = 0;
  let warnings = 0;
  let fixable = 0;
  for (const m of messages) {
    if (m.severity >= 2 || m.fatal) errors += 1;
    else warnings += 1;
    if (m.fix) fixable += 1;
  }
  return { errors, warnings, fixable };
}

/**
 * The fixes of every message of `ruleId`, in order and without overlaps — what one pass of
 * `eslint --fix --rule` would apply. Two fixes that touch the same text cannot both be applied to
 * it; the first wins and the next lint offers the rest, which is how ESLint itself does it.
 */
export function fixesForRule(messages: EslintMessage[], ruleId: string): EslintFix[] {
  const fixes = messages
    .filter((m) => m.ruleId === ruleId && m.fix)
    .map((m) => m.fix as EslintFix)
    .sort((a, b) => a.range[0] - b.range[0] || a.range[1] - b.range[1]);
  const kept: EslintFix[] = [];
  let end = -1;
  for (const fix of fixes) {
    if (fix.range[0] < end) continue;
    kept.push(fix);
    end = fix.range[1];
  }
  return kept;
}

/** Applies offset fixes to a text — for tests, and for a buffer with no model. */
export function applyFixes(text: string, fixes: EslintFix[]): string {
  let out = text;
  for (const fix of [...fixes].sort((a, b) => b.range[0] - a.range[0])) {
    out = out.slice(0, fix.range[0]) + fix.text + out.slice(fix.range[1]);
  }
  return out;
}

/**
 * "Desactivar la regla en esta línea": the comment to put on the line above `lineText`, or the
 * existing comment above extended with the rule.
 *
 * Inside JSX a `//` comment is text on the page, so a line that is markup (it starts with `<` or is
 * a `{…}` child) gets `{/* … *\/}`; in a Vue or Svelte template it is an HTML comment. The answer
 * says whether to insert a new line or replace the one above.
 */
export function disableComment(
  lineText: string,
  previousLine: string | null,
  ruleId: string,
  path: string,
): { kind: "insert"; text: string } | { kind: "replace"; text: string } {
  const existing = previousLine?.match(/eslint-disable-next-line\s+([\w@/.,\s-]+?)\s*(\*\/\}?|-->)?\s*$/);
  if (previousLine !== null && existing) {
    const rules = existing[1].split(",").map((r) => r.trim()).filter(Boolean);
    if (!rules.includes(ruleId)) {
      const at = previousLine.indexOf(existing[1]) + existing[1].length;
      return { kind: "replace", text: `${previousLine.slice(0, at)}, ${ruleId}${previousLine.slice(at)}` };
    }
    return { kind: "replace", text: previousLine };
  }
  const indent = lineText.match(/^\s*/)?.[0] ?? "";
  const body = lineText.trimStart();
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const markup = body.startsWith("<") || (body.startsWith("{") && !body.startsWith("{}"));
  if ((ext === "vue" || ext === "svelte" || ext === "astro") && body.startsWith("<")) {
    return { kind: "insert", text: `${indent}<!-- eslint-disable-next-line ${ruleId} -->` };
  }
  if ((ext === "jsx" || ext === "tsx") && markup) {
    return { kind: "insert", text: `${indent}{/* eslint-disable-next-line ${ruleId} */}` };
  }
  return { kind: "insert", text: `${indent}// eslint-disable-next-line ${ruleId}` };
}
