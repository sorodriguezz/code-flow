import { BookOpenCheck, Bot, Boxes, FileDiff, FlaskConical, GitPullRequest, Hand, KeyRound, PackageSearch, PenTool, Ruler, Send, ShieldCheck, SquareCheckBig, type LucideIcon } from "lucide-react";
import type { ChipTone } from "../../components/common/recipes";
import type { TranslationKey } from "../i18n/translations";
import { QUALITY_SEVERITIES, type QualityCounts, type QualityFinding, type QualityRunView, type QualitySeverity, type QualitySource, type QualityStatus } from "../../types/quality";

/** How each source is named and drawn. */
export const SOURCE_LABEL: Record<QualitySource, TranslationKey> = {
  hdp: "quality.source.hdp",
  reviewer: "quality.source.reviewer",
  tests: "quality.source.tests",
  manual_tests: "quality.source.manualTests",
  api_tests: "quality.source.apiTests",
  deps: "quality.source.deps",
  secrets: "quality.source.secrets",
  docs: "quality.source.docs",
  images: "quality.source.images",
  pr_review: "quality.source.prReview",
  agents: "quality.source.agents",
  design: "quality.source.design",
  design_diff: "quality.source.designDiff",
  contract: "quality.source.contract",
};

export const SOURCE_ICON: Record<QualitySource, LucideIcon> = {
  hdp: SquareCheckBig,
  reviewer: ShieldCheck,
  tests: FlaskConical,
  manual_tests: Hand,
  api_tests: Send,
  deps: PackageSearch,
  secrets: KeyRound,
  docs: BookOpenCheck,
  images: Boxes,
  pr_review: GitPullRequest,
  agents: Bot,
  design: PenTool,
  design_diff: Ruler,
  contract: FileDiff,
};

/** What each source checks, said under its name while it has never run. */
export const SOURCE_HINT: Record<QualitySource, TranslationKey> = {
  hdp: "quality.hint.hdp",
  reviewer: "quality.hint.reviewer",
  tests: "quality.hint.tests",
  manual_tests: "quality.hint.manualTests",
  api_tests: "quality.hint.apiTests",
  deps: "quality.hint.deps",
  secrets: "quality.hint.secrets",
  docs: "quality.hint.docs",
  images: "quality.hint.images",
  pr_review: "quality.hint.prReview",
  agents: "quality.hint.agents",
  design: "quality.hint.design",
  design_diff: "quality.hint.designDiff",
  contract: "quality.hint.contract",
};

/** The sources a repository is expected to have run before its code ships — what the view lists
 *  as «sin correr» while they have not, and what the pull request form counts as missing. The
 *  others show only once they have run: not every repository has a design or an API contract. */
export const EXPECTED: QualitySource[] = ["hdp", "reviewer", "tests", "deps", "secrets", "docs"];

export const SEVERITY_LABEL: Record<QualitySeverity, TranslationKey> = {
  blocker: "quality.severity.blocker",
  high: "quality.severity.high",
  medium: "quality.severity.medium",
  low: "quality.severity.low",
  info: "quality.severity.info",
};

export const SEVERITY_TONE: Record<QualitySeverity, ChipTone> = {
  blocker: "bad",
  high: "bad",
  medium: "warn",
  low: "info",
  info: "neutral",
};

/** The colour a severity is drawn in where there is no chip (a dot, a bar). */
export const SEVERITY_COLOR: Record<QualitySeverity, string> = {
  blocker: "var(--cf-danger)",
  high: "var(--cf-danger)",
  medium: "var(--cf-warning)",
  low: "var(--cf-blue)",
  info: "var(--cf-text-faint)",
};

export const STATUS_LABEL: Record<QualityStatus, TranslationKey> = {
  passed: "quality.status.passed",
  failed: "quality.status.failed",
  error: "quality.status.error",
};

export const STATUS_TONE: Record<QualityStatus, ChipTone> = {
  passed: "ok",
  failed: "bad",
  error: "warn",
};

export function total(counts: QualityCounts): number {
  return counts.blocker + counts.high + counts.medium + counts.low + counts.info;
}

/** The worst severity a run left, or null when it found nothing. */
export function worst(counts: QualityCounts): QualitySeverity | null {
  return QUALITY_SEVERITIES.find((severity) => counts[severity] > 0) ?? null;
}

/** The severities a run left, worst first, with how many of each. */
export function countsShown(counts: QualityCounts): { severity: QualitySeverity; count: number }[] {
  return QUALITY_SEVERITIES.filter((severity) => counts[severity] > 0).map((severity) => ({ severity, count: counts[severity] }));
}

/** Whether a run says something about the commit in view: it ran on this branch and this commit. */
export function current(run: QualityRunView): boolean {
  return !run.stale && !run.elsewhere;
}

export type Verdict = "passed" | "failed" | "error" | "unverified";

/**
 * A repository's standing on the commit in view, from the last run of each source: failed when a
 * run about this commit failed, error when one could not finish, passed only when nothing failed
 * **and** every expected source ran on this commit — otherwise unverified. A run on an older
 * commit or another branch proves nothing about this one, in either direction.
 */
export function verdictOf(runs: QualityRunView[]): Verdict {
  const now = runs.filter(current);
  if (now.some((run) => run.status === "failed")) return "failed";
  if (now.some((run) => run.status === "error")) return "error";
  return EXPECTED.every((source) => now.some((run) => run.source === source)) ? "passed" : "unverified";
}

/** The expected sources with nothing to say about the commit in view: never ran, ran on an older
 *  commit, or only on another branch. */
export function missing(runs: QualityRunView[]): QualitySource[] {
  return EXPECTED.filter((source) => !runs.some((run) => run.source === source && current(run)));
}

/** Findings narrowed to some severities and a text (title, rule, path), case and accents apart. */
export function filterFindings(findings: QualityFinding[], severities: ReadonlySet<QualitySeverity>, text: string): QualityFinding[] {
  const fold = (value: string) => value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const words = fold(text).split(/\s+/).filter(Boolean);
  return findings.filter((finding) => {
    if (severities.size > 0 && !severities.has(finding.severity)) return false;
    if (words.length === 0) return true;
    const hay = fold(`${finding.title} ${finding.rule} ${finding.path}`);
    return words.every((word) => hay.includes(word));
  });
}

/** A commit's hash as it is shown. */
export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}
