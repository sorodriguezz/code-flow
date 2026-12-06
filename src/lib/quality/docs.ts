/**
 * «Documentación» on screen: where a finding's document is, and the fix it offers when git knows
 * where a file went. The check itself is in Rust (`docs_check`).
 */
import type { QualityFinding } from "../../types/quality";

/** What a finding of the documents' check is about. */
export type DocPlace = { kind: "note"; id: string } | { kind: "arch"; id: string } | { kind: "file"; path: string };

/** A finding's `path`: a note (`note:<id>`), an architecture document (`arch:<id>`), or a file of
 *  the repository. `null` when it names nothing. */
export function docPlace(path: string): DocPlace | null {
  if (!path) return null;
  if (path.startsWith("note:")) return path.length > 5 ? { kind: "note", id: path.slice(5) } : null;
  if (path.startsWith("arch:")) return path.length > 5 ? { kind: "arch", id: path.slice(5) } : null;
  return { kind: "file", path };
}

/**
 * The replacement a finding offers. The check writes it one way only — «Cambia `a` por `b`: …» —
 * and only when git recorded the rename, so anything else («puede que ahora sea…») is advice and
 * gets no button.
 */
export function docFix(fix: string): { from: string; to: string } | null {
  const found = /^Cambia `([^`]+)` por `([^`]+)`: /.exec(fix);
  return found ? { from: found[1], to: found[2] } : null;
}

/** The fix «Aplicar» can write: one the check offered, on a line of a file of the repository. A
 *  note or an architecture document is the person's to edit where it lives. */
export function appliable(finding: QualityFinding): { path: string; line: number; from: string; to: string } | null {
  const place = docPlace(finding.path);
  const fix = docFix(finding.fix);
  if (!fix || place?.kind !== "file" || !finding.line) return null;
  return { path: place.path, line: finding.line, ...fix };
}

/** The lines of a note that cite something gone, each once, for the mark beside the citation. */
export function markedLines(marks: readonly { line: number }[]): number[] {
  return [...new Set(marks.map((mark) => mark.line))].sort((a, b) => a - b);
}
