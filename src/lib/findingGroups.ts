import { SEVERITY_LABELS, type AnalysisFinding } from "./parseAnalysis";

export type FindingGrouping = "severity" | "file";

export interface FindingGroup {
  /** The severity's label or the file's path; empty for findings that name no file. */
  key: string;
  findings: AnalysisFinding[];
}

/** The list in groups: severities most severe first, files in the order they first appear. */
export function groupFindings(findings: AnalysisFinding[], by: FindingGrouping): FindingGroup[] {
  const groups = new Map<string, AnalysisFinding[]>();
  if (by === "severity") for (const label of SEVERITY_LABELS) groups.set(label, []);
  for (const finding of findings) {
    const key = by === "severity" ? finding.severityLabel : (finding.location?.file ?? "");
    const group = groups.get(key);
    if (group) group.push(finding);
    else groups.set(key, [finding]);
  }
  return [...groups].filter(([, list]) => list.length > 0).map(([key, list]) => ({ key, findings: list }));
}

export interface ReportSummary {
  /** What qualifies the whole review — part of it went unread, the gate proves nothing. */
  warnings: string[];
  /** How the review was made: scope, checks, what was carried over. */
  facts: string[];
  /** The first paragraph of the reviewer's own words. */
  lead: string;
  /** The rest of them, as Markdown. */
  body: string;
}

const FACT_RE = /^(🔁|🚦|🔍|🔎|↪️?|ℹ️?|⚠️?)\s*/u;

/**
 * A report's prose taken apart: the machine's status lines it opens with (`render::review_markdown`
 * and `delta_banner` on the backend) and the narrative under them. The re-review counts and the gate
 * are dropped — the panel draws both from the run's memory and its findings.
 */
export function splitReportSummary(summary: string): ReportSummary {
  const lines = summary.split("\n");
  const out: ReportSummary = { warnings: [], facts: [], lead: "", body: "" };
  let at = 0;
  for (; at < lines.length; at++) {
    const line = lines[at].trim();
    if (!line) continue;
    const mark = line.match(FACT_RE);
    if (!mark) break;
    const text = line.slice(mark[0].length);
    if (mark[1].startsWith("⚠")) out.warnings.push(text);
    else if (mark[1] !== "🔁" && mark[1] !== "🚦") out.facts.push(text);
  }
  const rest = lines.slice(at).join("\n").trim();
  const [first = "", ...others] = rest.split(/\n\s*\n/);
  // A list or a heading is not an opening sentence: it stays whole, in the body.
  if (/^(#|[-*] |\d+\. |```|\||👍|\*\*[^*]+:\*\*)/u.test(first)) out.body = rest;
  else {
    out.lead = first.replace(/\n/g, " ").trim();
    out.body = others.join("\n\n").trim();
  }
  return out;
}
