import { useMemo, useState, type ReactNode } from "react";
import { ArrowLeft, Check, CheckCheck, ListChecks, Loader2, MessageSquarePlus } from "lucide-react";
import { AiWand } from "../common/AiGlyph";
import { buttonClass } from "../common/Button";
import { Checkbox } from "../common/Checkbox";
import { Tooltip } from "../common/Tooltip";
import { chipClass } from "../common/recipes";
import { locationLabel, type AnalysisFinding } from "../../lib/parseAnalysis";
import { groupFindings, type FindingGrouping } from "../../lib/findingGroups";
import { isAgenticProvider } from "../../lib/aiProviders";
import { useTaskProvider } from "../../state/aiProviderStore";
import { useAiPanelStore, type TabView } from "../../state/aiPanelStore";
import { EMPTY_RESOLUTIONS, resolutionRunKey, useResolutionsStore } from "../../state/resolutionsStore";
import { useT } from "../../state/languageStore";
import { ChatModelPicker } from "./ChatModelPicker";
import {
  DiscardedChip,
  InlineMarkdown,
  isDiscarded,
  SEVERITY_STYLE,
  useFixVerifyCommand,
  useResolveFindingsTogether,
  type FindingMark,
} from "./FindingCard";
import { textAreaClass } from "./docParts";

const EMPTY_FLAGS: Record<string, boolean> = {};
const NONE: AnalysisFinding[] = [];

export interface FixSelection {
  /** Whether ticking findings to fix them together is on offer here at all. */
  enabled: boolean;
  chosen: AnalysisFinding[];
  isPicked: (id: string) => boolean;
  canPick: (finding: AnalysisFinding) => boolean;
  isFixing: (finding: AnalysisFinding) => boolean;
  isFixed: (finding: AnalysisFinding) => boolean;
  toggle: (id: string) => void;
  /** Ticks or unticks these, leaving every other tick as it is. */
  setMany: (findings: AnalysisFinding[], on: boolean) => void;
  clear: () => void;
  /** Fixes the ticked ones in one run; the ticks go once it is under way. */
  fix: (extraInstructions: string, verifyCommand: string | null) => Promise<void>;
}

/**
 * "Fix the selected ones": which findings are ticked, and the one run that fixes them all.
 *
 * Shared by the pull request's review and the change analysis. The ticks live in the tab's view, so
 * leaving the tab mid-choice loses nothing. A finding ruled out, or already being fixed, is never
 * part of the choice even if its tick was left behind.
 */
export function useFixSelection({
  tabKey,
  projectId,
  prSourceBranch,
  findings,
  keyOf,
  available,
}: {
  tabKey: string;
  /** Null for a review with no working copy: there is nothing to fix in. */
  projectId: string | null;
  /** A pull request's branch, which has to be checked out before anything is written. */
  prSourceBranch?: string;
  /** What still stands — the findings a human has not ruled out. */
  findings: AnalysisFinding[];
  keyOf: (finding: AnalysisFinding) => string;
  /** False while the findings on screen are not the current ones (an earlier run, a run under way). */
  available: boolean;
}): FixSelection {
  const picks = useAiPanelStore((s) => s.view[tabKey]?.fixPicked ?? EMPTY_FLAGS);
  const running = useResolutionsStore((s) => s.running);
  const resolutions = useResolutionsStore((s) => (projectId ? (s.byProject[projectId] ?? EMPTY_RESOLUTIONS) : EMPTY_RESOLUTIONS));
  const provider = useTaskProvider("fix");
  const together = useResolveFindingsTogether(projectId ?? undefined, prSourceBranch);
  const enabled = available && projectId !== null && findings.length > 1 && isAgenticProvider(provider);
  const isFixing = (finding: AnalysisFinding) => projectId !== null && Boolean(running[resolutionRunKey(projectId, keyOf(finding))]);
  const canPick = (finding: AnalysisFinding) => enabled && findings.includes(finding) && !isFixing(finding);
  const chosen = enabled ? findings.filter((f) => picks[f.id] && canPick(f)) : NONE;
  const write = (next: Record<string, boolean>) => useAiPanelStore.getState().setView(tabKey, { fixPicked: next });
  const setMany = (list: AnalysisFinding[], on: boolean) => {
    const next = { ...picks };
    for (const finding of list) {
      if (on) next[finding.id] = true;
      else delete next[finding.id];
    }
    write(next);
  };
  return {
    enabled,
    chosen,
    isPicked: (id) => Boolean(picks[id]),
    canPick,
    isFixing,
    isFixed: (finding) => Boolean(resolutions[keyOf(finding)]),
    toggle: (id) => write({ ...picks, [id]: !picks[id] }),
    setMany,
    clear: () => write({}),
    fix: (extra, verifyCommand) =>
      together(
        chosen.map((finding) => ({ finding, resolutionKey: keyOf(finding) })),
        verifyCommand,
        extra,
        // Only once it starts: refusing to switch branches must not cost the selection.
        () => write({}),
      ),
  };
}

/** The bottom bar while findings are ticked to be fixed together. */
export function FixSelectionBar({ selection, total, projectId }: { selection: FixSelection; total: number; projectId: string }) {
  const t = useT();
  const verify = useFixVerifyCommand(projectId);
  const command = verify.command?.trim() || null;
  const [noteOpen, setNoteOpen] = useState(false);
  const [extra, setExtra] = useState("");
  const [starting, setStarting] = useState(false);
  const start = async () => {
    setStarting(true);
    try {
      await selection.fix(extra.trim(), command);
    } finally {
      setStarting(false);
    }
  };
  return (
    <div className="space-y-2">
      {noteOpen && (
        <textarea
          data-ai-input
          autoFocus
          rows={2}
          value={extra}
          onChange={(e) => setExtra(e.target.value)}
          aria-label={t("finding.addInstructions")}
          placeholder={t("finding.instructionsPlaceholder")}
          className={textAreaClass}
        />
      )}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className="shrink-0 text-[12px] font-semibold tabular-nums">
          {t("doc.selectedOf", { n: selection.chosen.length, total })}
        </span>
        {/* The engine the fix runs on — the `fix` row, not the review's own: what found the problems
            and what edits the files are routed separately. */}
        <ChatModelPicker task="fix" liveModel={null} chatActive={false} />
        <Tooltip label={command ? t("finding.verifyWithHint", { command }) : t("finding.verifyOffHint")}>
          <span
            className={`flex shrink-0 items-center gap-1 text-[12px] ${command ? "text-[var(--cf-success)]" : "text-[var(--cf-text-faint)]"}`}
          >
            <ListChecks size={13} className="shrink-0" />
            <span className="hidden @[34rem]:inline">{command ? t("finding.verifyOn") : t("finding.verifyOff")}</span>
          </span>
        </Tooltip>
        <Tooltip label={t("finding.addInstructions")}>
          <button
            onClick={() => setNoteOpen((open) => !open)}
            aria-label={t("finding.addInstructions")}
            aria-expanded={noteOpen}
            className={buttonClass({ variant: "ghost", size: "sm", className: extra.trim() ? "text-[var(--cf-accent)]" : undefined })}
          >
            <MessageSquarePlus size={13} />
          </button>
        </Tooltip>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          <button onClick={selection.clear} className={buttonClass({ variant: "ghost", size: "md" })}>
            {t("common.cancel")}
          </button>
          <button
            onClick={() => void start()}
            disabled={starting}
            title={t("analyze.fixManyHint")}
            className={buttonClass({ variant: "primary", size: "md" })}
          >
            {starting ? <Loader2 size={14} className="animate-spin" /> : <AiWand size={14} />}
            {t("analyze.fixMany", { n: selection.chosen.length })}
          </button>
        </span>
      </div>
    </div>
  );
}

/** What a finding's row says at its right edge. */
function RowState({ mark, delta, fixing, fixed }: { mark?: FindingMark | null; delta?: "new" | "kept"; fixing: boolean; fixed: boolean }) {
  const t = useT();
  if (isDiscarded(mark)) return <DiscardedChip estado={mark?.estado ?? ""} />;
  if (fixing) return <Loader2 size={13} className="animate-spin text-[var(--cf-accent)]" aria-label={t("finding.resolving")} />;
  if (fixed) {
    return (
      <span className={chipClass("ok")}>
        <Check size={12} />
        {t("finding.fixedShort")}
      </span>
    );
  }
  if (!delta) return null;
  return (
    <span className={`text-[11px] ${delta === "new" ? "text-[var(--cf-accent)]" : "text-[var(--cf-text-faint)]"}`}>
      {t(delta === "new" ? "finding.stateNew" : "finding.stateKept")}
    </span>
  );
}

/**
 * The findings of a review or an analysis: a compact list in groups, and the one being read.
 *
 * Wide, the two sit side by side and the detail stays in view while the list scrolls; narrow, the
 * detail takes the list's place, with a way back. A row says only what choosing needs — how bad,
 * what, where, and what became of it — so thirty findings can be scanned; the reasoning is in the
 * detail.
 */
export function FindingsPane({
  findings,
  groupBy,
  split,
  height,
  picked,
  open,
  setView,
  selection,
  marks,
  deltas,
  stale = false,
  leading,
  below,
  detail,
}: {
  findings: AnalysisFinding[];
  groupBy: FindingGrouping;
  split: boolean;
  /** The visible height of the scroll box: the detail scrolls inside it when it is the longer one. */
  height: number;
  picked: AnalysisFinding | null;
  /** Narrow layout only: the detail is on screen instead of the list. */
  open: boolean;
  setView: (patch: Partial<TabView>) => void;
  selection: FixSelection;
  marks?: Map<string, FindingMark>;
  deltas?: Map<string, "new" | "kept">;
  /** An earlier run's findings, shown while a new one runs — readable, visibly not current. */
  stale?: boolean;
  /** Replaces the fix ticks — the publish step has its own. */
  leading?: (finding: AnalysisFinding) => ReactNode;
  /** Under a row: the publish step's comment editor. */
  below?: (finding: AnalysisFinding) => ReactNode;
  detail: (finding: AnalysisFinding) => ReactNode;
}) {
  const t = useT();
  const groups = useMemo(() => groupFindings(findings, groupBy), [findings, groupBy]);
  const ticks = selection.enabled && !leading;
  // Already fixed ones can be ticked by hand, but "all" means the ones still waiting.
  const waiting = (list: AnalysisFinding[]) => list.filter((f) => selection.canPick(f) && !selection.isFixed(f));
  const manyBox = (list: AnalysisFinding[], label: string) => {
    const able = waiting(list);
    const n = able.filter((f) => selection.isPicked(f.id)).length;
    return (
      <span className="flex shrink-0" title={label}>
        <Checkbox
          checked={able.length > 0 && n === able.length}
          indeterminate={n > 0 && n < able.length}
          disabled={able.length === 0}
          onChange={() => selection.setMany(able, n < able.length)}
        />
      </span>
    );
  };

  if (!split && open && picked) {
    return (
      <div>
        <button onClick={() => setView({ detailOpen: false })} className={buttonClass({ variant: "ghost", size: "sm", className: "ml-2 mt-2" })}>
          <ArrowLeft size={13} />
          {t("doc.findings")}
        </button>
        <div className={stale ? "opacity-55" : ""}>{detail(picked)}</div>
      </div>
    );
  }

  const list = (
    <div className={`pb-2 ${stale ? "opacity-55" : ""}`}>
      {ticks && (
        <label className="flex cursor-pointer items-center gap-2 px-3.5 pb-1 pt-2.5 text-[12px] text-[var(--cf-text-muted)]">
          {manyBox(findings, t("analyze.selectToFix"))}
          {t("analyze.selectToFix")}
        </label>
      )}
      {groups.map((group) => (
        <div key={group.key} role="group" aria-label={group.key || t("finding.noFile")}>
          <div className="flex items-center gap-2 px-3.5 pb-1 pt-2.5 text-[11.5px] font-semibold text-[var(--cf-text-muted)]">
            {ticks && groups.length > 1 && manyBox(group.findings, t("doc.selectGroup"))}
            <span className={`truncate ${groupBy === "file" ? "font-mono text-[11px] font-medium" : ""}`} title={group.key}>
              {group.key || t("finding.noFile")}
            </span>
            <span className="font-normal tabular-nums text-[var(--cf-text-faint)]">{group.findings.length}</span>
          </div>
          {group.findings.map((finding) => {
            const { icon: Icon, tone, labelKey } = SEVERITY_STYLE[finding.severity];
            const current = split && finding.id === picked?.id;
            const mark = marks?.get(finding.id);
            const file = finding.location?.file.split("/").pop();
            return (
              <div key={finding.id}>
                <div
                  className={`flex items-start gap-2 px-3.5 transition-colors duration-100 ${
                    current ? "bg-[var(--cf-accent-soft)]" : "hover:bg-[var(--cf-hover)]"
                  } ${isDiscarded(mark) ? "opacity-55" : ""}`}
                >
                  {leading?.(finding)}
                  {ticks && (
                    <span className="mt-[9px] flex shrink-0">
                      <Checkbox
                        checked={selection.canPick(finding) && selection.isPicked(finding.id)}
                        disabled={!selection.canPick(finding)}
                        onChange={() => selection.toggle(finding.id)}
                      />
                    </span>
                  )}
                  <button
                    onClick={() => setView({ picked: finding.id, detailOpen: true })}
                    aria-current={current || undefined}
                    className="flex min-w-0 flex-1 items-start gap-2 py-2 text-left outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--cf-accent-line)]"
                  >
                    <Icon
                      size={13}
                      aria-label={t(labelKey)}
                      className={`mt-[3px] shrink-0 ${
                        tone === "bad" ? "text-[var(--cf-danger)]" : tone === "warn" ? "text-[var(--cf-warning)]" : "text-[var(--cf-text-faint)]"
                      }`}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 text-[13px] font-medium leading-snug text-[var(--cf-text)]">
                        <InlineMarkdown text={finding.subtitle} className="cf-markdown-inline" />
                      </span>
                      {finding.location && (
                        <span className="mt-0.5 block truncate font-mono text-[11px] text-[var(--cf-text-faint)]" title={locationLabel(finding.location)}>
                          {file}:{finding.location.startLine}
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 flex shrink-0 items-center">
                      <RowState mark={mark} delta={deltas?.get(finding.id)} fixing={selection.isFixing(finding)} fixed={selection.isFixed(finding)} />
                    </span>
                  </button>
                </div>
                {below?.(finding)}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );

  if (!split) return <div className="border-t border-[var(--cf-border)]">{list}</div>;
  return (
    <div className="grid grid-cols-[minmax(0,5fr)_minmax(0,7fr)] items-start border-t border-[var(--cf-border)]">
      {list}
      <div
        key={picked?.id}
        className="sticky top-0 self-stretch overflow-auto border-l border-[var(--cf-border)]"
        style={height > 0 ? { maxHeight: height } : undefined}
      >
        {picked && <div className={stale ? "opacity-55" : ""}>{detail(picked)}</div>}
      </div>
    </div>
  );
}

/** The findings earlier reviews of this pull request reported and a later one found fixed. */
export function ResolvedFindings({ findings }: { findings: { id: string; title: string; file: string | null; how: string | null }[] }) {
  const t = useT();
  if (findings.length === 0) {
    return <p className="px-1 py-6 text-center text-[12px] text-[var(--cf-text-faint)]">{t("doc.noneResolved")}</p>;
  }
  return (
    <ul className="divide-y divide-[var(--cf-border)]">
      {findings.map((finding) => (
        <li key={finding.id} className="flex select-text items-start gap-2 py-2.5">
          <CheckCheck size={14} className="mt-[3px] shrink-0 text-[var(--cf-success)]" />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-medium leading-snug">
              <InlineMarkdown text={finding.title} className="cf-markdown-inline" />
            </p>
            {finding.how && (
              <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--cf-text-muted)]">
                <InlineMarkdown text={finding.how} className="cf-markdown-inline" />
              </p>
            )}
            {finding.file && <p className="mt-0.5 truncate font-mono text-[11px] text-[var(--cf-text-faint)]" title={finding.file}>{finding.file}</p>}
          </div>
          <span className="shrink-0 font-mono text-[11px] text-[var(--cf-text-faint)]">{finding.id}</span>
        </li>
      ))}
    </ul>
  );
}
