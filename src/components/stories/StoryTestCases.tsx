import { useEffect, useMemo, useState } from "react";
import { Bug, Check, ExternalLink, FileCode2, FlaskConical, Hand, LoaderCircle, Pencil, Play, Plus, RefreshCw, Search, Sparkles, Square, Trash2, TriangleAlert, X } from "lucide-react";
import { AiRunLog } from "../ai/AiRunLog";
import { Button } from "../common/Button";
import { Select } from "../common/Select";
import { Tooltip } from "../common/Tooltip";
import { chipClass, fieldClass, type ChipTone } from "../common/recipes";
import { StoryDefectDialog } from "./StoryDefectDialog";
import { askInRepoChat } from "../../lib/aiPanelNav";
import { ago } from "../../lib/relativeAgo";
import { openExternalUrl } from "../../lib/tauri/commands";
import {
  KIND_LABEL,
  RUNNER_LABEL,
  STATE_LABEL,
  STATE_TONE,
  coverageParts,
  groupByCriterion,
  headline,
  writeTarget,
  writeTestPrompt,
  type WriteTarget,
} from "../../lib/stories/testCases";
import type { TranslationKey } from "../../lib/i18n/translations";
import { confirmAction } from "../../state/confirmStore";
import { useLanguageStore, useT, type Translate } from "../../state/languageStore";
import { useStoryTestsStore } from "../../state/storyTestsStore";
import { pushErrorToast, pushSuccessToast } from "../../state/toastStore";
import type { StoryDraft } from "../../types/domain";
import { CASE_KINDS, type CaseKind, type RepoTests, type StoryCases, type StoryTestCase } from "../../types/storyTests";

interface CaseEdit {
  /** `null` for a case being written by hand. */
  caseId: string | null;
  criterionIndex: number;
  title: string;
  steps: string;
  kind: CaseKind;
}

interface FileEdit {
  caseId: string;
  projectId: string;
  path: string;
}

/** What a case's last result says, read against the commit its repository is on. A result with no
 *  commit (a mark by hand on a story with no repository) claims nothing about one. */
function resultChip(testCase: StoryTestCase): { key: TranslationKey; tone: ChipTone } {
  const stale = testCase.standing === "stale";
  const committed = testCase.resultSha !== "";
  switch (testCase.result) {
    case "passed":
      if (!committed) return { key: "stories.tests.result.passed", tone: "ok" };
      return stale ? { key: "stories.tests.result.passedStale", tone: "warn" } : { key: "stories.tests.result.passedCurrent", tone: "ok" };
    case "failed":
      if (!committed) return { key: "stories.tests.result.failed", tone: "bad" };
      return stale ? { key: "stories.tests.result.failedStale", tone: "bad" } : { key: "stories.tests.result.failedCurrent", tone: "bad" };
    case "error":
      return { key: "stories.tests.result.error", tone: "warn" };
    default:
      return { key: "stories.tests.result.none", tone: "neutral" };
  }
}

function blockedReason(t: Translate, target: WriteTarget): string {
  if (!("blocked" in target)) return "";
  if (target.blocked === "noRepo") return t("stories.tests.writeBlocked.noRepo");
  if (target.blocked === "noRunner") {
    return target.other.length > 0 ? t("stories.tests.writeBlocked.other", { other: target.other.join(", ") }) : t("stories.tests.writeBlocked.noRunner");
  }
  return "";
}

/**
 * «Casos de prueba» of one story, inside its open card: the cases under the criterion each proves,
 * what each criterion's standing is on the commit in view, and the way from a case to a test that
 * ran — or to a defect when it failed.
 *
 * Everything shown is the backend's answer (`story_cases_list`): this component decides nothing
 * about what passed, it only asks for changes and draws what comes back.
 */
export function StoryTestCases({ batchId, story }: { batchId: string; story: StoryDraft }) {
  const t = useT();
  const language = useLanguageStore((s) => s.language);
  const view = useStoryTestsStore((s) => s.byStory[story.id]);
  const generatingRun = useStoryTestsStore((s) => s.generating[story.id]);
  const generatingSince = useStoryTestsStore((s) => s.generatingSince[story.id]);
  const runningHere = useStoryTestsStore((s) => s.running[story.id] === true);
  const busy = useStoryTestsStore((s) => s.busy[story.id] === true);
  const [editing, setEditing] = useState<CaseEdit | null>(null);
  const [filing, setFiling] = useState<FileEdit | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [defectFor, setDefectFor] = useState<string | null>(null);

  // The saved criteria, not the ones being typed: a case is tied to what the story *is*, and the
  // card saves on blur — the view follows right after.
  useEffect(() => {
    void useStoryTestsStore.getState().load(batchId, story.id);
  }, [batchId, story.id, story.acceptance_criteria]);

  const store = useStoryTestsStore.getState;
  const grouped = useMemo(() => (view ? groupByCriterion(view) : null), [view]);
  const running = runningHere || view?.running === true;
  const generating = generatingRun !== undefined;

  if (!view || !grouped) {
    return (
      <Section t={t}>
        <p className="flex items-center gap-1.5 text-[11px] text-[var(--cf-text-muted)]">
          <LoaderCircle size={11} className="animate-spin" />
          {t("stories.tests.loading")}
        </p>
      </Section>
    );
  }

  const criteria = view.criteria.map((criterion) => criterion.text);
  const proposals = view.cases.filter((c) => c.status === "proposed");
  const accepted = view.cases.filter((c) => c.status === "accepted");
  const runnable = accepted.filter((c) => c.kind !== "manual" && c.testPath !== "");
  const unwritten = accepted.filter((c) => c.kind !== "manual" && c.testPath === "" && c.criterion !== null);
  const parts = coverageParts(view.summary);
  const locked = busy || running;

  /** Hands cases to the chat of the repository they would be written in — one message for all of
   *  them, so the chat reads the repository's conventions once. */
  const write = async (cases: StoryTestCase[]) => {
    const first = cases[0];
    if (!first) return;
    const target = writeTarget(view.repos, first);
    if ("blocked" in target) {
      pushErrorToast(blockedReason(t, target));
      return;
    }
    const ok = await store().requestWrite(
      batchId,
      story.id,
      cases.map((c) => c.id),
      target.repo.projectId,
    );
    if (!ok) return;
    askInRepoChat(target.repo.projectId, writeTestPrompt(t, { storyTitle: story.title, narrative: story.narrative, criteria, cases, runner: target.runner }), { send: true });
    pushSuccessToast(t("stories.tests.writeSent", { repo: target.repo.name }));
  };

  /** The unwritten cases that share the first one's repository and runner: one hand-off. */
  const writeMissing = () => {
    const keyOf = (testCase: StoryTestCase) => {
      const target = writeTarget(view.repos, testCase);
      return "blocked" in target ? null : `${target.repo.projectId}|${target.runner.kind}|${target.runner.cwd}`;
    };
    const first = unwritten.find((c) => keyOf(c) !== null);
    if (!first) {
      const sample = unwritten[0];
      if (sample) pushErrorToast(blockedReason(t, writeTarget(view.repos, sample)));
      return;
    }
    const key = keyOf(first);
    void write(unwritten.filter((c) => keyOf(c) === key));
  };

  const saveEdit = async () => {
    if (!editing) return;
    const ok = await store().save(batchId, story.id, editing.caseId, { criterionIndex: editing.criterionIndex, title: editing.title, steps: editing.steps, kind: editing.kind });
    if (ok) setEditing(null);
  };

  const saveFile = async () => {
    if (!filing) return;
    const ok = await store().setFile(batchId, story.id, filing.caseId, filing.projectId, filing.path.trim());
    if (ok) setFiling(null);
  };

  const mark = async (testCase: StoryTestCase, passed: boolean) => {
    const ok = await store().mark(batchId, story.id, testCase.id, passed, notes[testCase.id] ?? "");
    if (ok) setNotes((current) => ({ ...current, [testCase.id]: "" }));
  };

  const editor = editing && (
    <CaseEditor t={t} edit={editing} criteria={criteria} busy={busy} onChange={setEditing} onSave={() => void saveEdit()} onCancel={() => setEditing(null)} />
  );

  const renderCase = (testCase: StoryTestCase) => {
    if (editing?.caseId === testCase.id) return <li key={testCase.id}>{editor}</li>;
    const proposed = testCase.status === "proposed";
    const manual = testCase.kind === "manual";
    const chip = resultChip(testCase);
    const target = writeTarget(view.repos, testCase);
    const repo = view.repos.find((r) => r.projectId === testCase.projectId);
    const missing = view.missingFiles.includes(testCase.id);
    const failed = testCase.result === "failed" || testCase.result === "error";
    const startEdit = () => setEditing({ caseId: testCase.id, criterionIndex: testCase.criterion ?? 0, title: testCase.title, steps: testCase.steps, kind: testCase.kind });
    return (
      <li key={testCase.id} className={`rounded-md border px-2 py-1.5 ${proposed ? "border-dashed border-[var(--cf-accent-line)]" : "border-[var(--cf-border)]"}`}>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={chipClass(manual ? "info" : "neutral")}>
            {manual ? <Hand size={10} /> : <FlaskConical size={10} />}
            {t(KIND_LABEL[testCase.kind])}
          </span>
          <span className="min-w-0 flex-1 basis-40 text-[12px] font-medium text-[var(--cf-text)]">{testCase.title}</span>
          {proposed ? (
            <span className={chipClass("accent")}>{t("stories.tests.proposal")}</span>
          ) : (
            <span className={chipClass(chip.tone)}>
              {t(chip.key)}
              {testCase.resultBy === "person" && ` · ${t("stories.tests.byPerson")}`}
            </span>
          )}
        </div>

        {testCase.steps && <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[var(--cf-text-muted)]">{testCase.steps}</pre>}

        {testCase.tie === "drifted" && !proposed && (
          <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--cf-warning)]">
            <TriangleAlert size={11} className="shrink-0" />
            <span className="min-w-0 flex-1 basis-40">{t("stories.tests.drifted")}</span>
            <Button
              size="sm"
              variant="ghost"
              disabled={locked}
              onClick={() => void store().save(batchId, story.id, testCase.id, { criterionIndex: testCase.criterion ?? 0, title: testCase.title, steps: testCase.steps, kind: testCase.kind })}
            >
              {t("stories.tests.stillValid")}
            </Button>
          </p>
        )}

        {/* Where its test is: the file a chat wrote, found by its marker, or one named by hand. */}
        {!proposed && !manual && (
          <div className="mt-1 text-[11px] text-[var(--cf-text-muted)]">
            {filing?.caseId === testCase.id ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {view.repos.length > 1 && (
                  <Select
                    size="field"
                    value={filing.projectId}
                    ariaLabel={t("stories.tests.fileRepo")}
                    onChange={(projectId) => setFiling({ ...filing, projectId })}
                    options={view.repos.map((r) => ({ value: r.projectId, label: r.name }))}
                  />
                )}
                <input
                  autoFocus
                  value={filing.path}
                  aria-label={t("stories.tests.setFile")}
                  placeholder={t("stories.tests.filePlaceholder")}
                  onChange={(e) => setFiling({ ...filing, path: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void saveFile();
                    if (e.key === "Escape") setFiling(null);
                  }}
                  className={fieldClass({ size: "sm", className: "min-w-0 flex-1 basis-40 font-mono" })}
                />
                <Button size="sm" variant="primary" disabled={busy} onClick={() => void saveFile()}>
                  {t("stories.tests.save")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setFiling(null)}>
                  {t("stories.tests.cancel")}
                </Button>
              </div>
            ) : (
              <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <FileCode2 size={11} className="shrink-0" />
                {testCase.testPath ? (
                  <span className="min-w-0 break-all font-mono text-[var(--cf-text)]">
                    {view.repos.length > 1 && repo ? `${repo.name}: ` : ""}
                    {testCase.testPath}
                  </span>
                ) : (
                  <span>
                    {t("stories.tests.noFile")}
                    {testCase.writeRequestedAt && ` · ${t("stories.tests.writeRequested", { when: ago(Date.parse(testCase.writeRequestedAt) / 1000, language) })}`}
                  </span>
                )}
                {missing && <span className="text-[var(--cf-warning)]">· {t("stories.tests.fileMissing")}</span>}
              </p>
            )}
          </div>
        )}

        {/* What the last result was evidence of: when, on which commit, and what it printed. */}
        {!proposed && testCase.result !== "" && (
          <div className="mt-1 text-[11px] text-[var(--cf-text-muted)]">
            <p>
              {[
                testCase.resultAt ? ago(Date.parse(testCase.resultAt) / 1000, language) : "",
                testCase.resultSha ? testCase.resultSha.slice(0, 8) : "",
                testCase.resultBranch,
                testCase.resultDirty ? t("stories.tests.dirty") : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {testCase.resultNote && <p className="mt-0.5 whitespace-pre-wrap break-words text-[var(--cf-text)]">{testCase.resultNote}</p>}
            {testCase.resultOutput && (
              <details className="mt-0.5" open={false}>
                <summary className="cursor-pointer select-none rounded hover:text-[var(--cf-text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cf-accent)]">
                  {t("stories.tests.output")}
                  {testCase.resultCommand && <span className="ml-1.5 font-mono">{testCase.resultCommand}</span>}
                </summary>
                <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-[var(--cf-press)] p-2 font-mono text-[11px] leading-relaxed text-[var(--cf-text)]">
                  {testCase.resultOutput}
                </pre>
              </details>
            )}
          </div>
        )}

        {/* A manual case is judged by a person: the note travels with the mark. */}
        {!proposed && manual && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <input
              value={notes[testCase.id] ?? ""}
              aria-label={t("stories.tests.note")}
              placeholder={t("stories.tests.notePlaceholder")}
              onChange={(e) => setNotes((current) => ({ ...current, [testCase.id]: e.target.value }))}
              className={fieldClass({ size: "sm", className: "min-w-0 flex-1 basis-40" })}
            />
            <Tooltip label={t("stories.tests.markHint")}>
              <Button size="sm" disabled={locked} onClick={() => void mark(testCase, true)}>
                <Check size={11} />
                {t("stories.tests.markPassed")}
              </Button>
            </Tooltip>
            <Tooltip label={t("stories.tests.markHint")}>
              <Button size="sm" disabled={locked} onClick={() => void mark(testCase, false)}>
                <X size={11} />
                {t("stories.tests.markFailed")}
              </Button>
            </Tooltip>
          </div>
        )}

        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          {proposed ? (
            <>
              <Button size="sm" variant="primary" disabled={locked} onClick={() => void store().decide(batchId, story.id, [testCase.id], true)}>
                <Check size={11} />
                {t("stories.tests.accept")}
              </Button>
              <Button size="sm" variant="ghost" disabled={locked} onClick={startEdit}>
                <Pencil size={11} />
                {t("stories.tests.edit")}
              </Button>
              <Button size="sm" variant="ghost" disabled={locked} onClick={() => void store().decide(batchId, story.id, [testCase.id], false)}>
                <X size={11} />
                {t("stories.tests.discard")}
              </Button>
            </>
          ) : (
            <>
              {!manual &&
                testCase.testPath === "" &&
                ("blocked" in target ? (
                  // Said in the row only when it is about this case's kind: a set with no repository,
                  // or one that tests with something else, already says so once, above.
                  target.blocked === "noRunner" &&
                  view.repos.some((r) => r.runners.length > 0) && <span className="text-[11px] text-[var(--cf-warning)]">{t("stories.tests.writeBlocked.noRunner")}</span>
                ) : (
                  <Tooltip label={t("stories.tests.writeHint", { repo: target.repo.name, runner: RUNNER_LABEL[target.runner.kind] })}>
                    <Button size="sm" variant="primary" disabled={locked || testCase.criterion === null} onClick={() => void write([testCase])}>
                      <Sparkles size={11} />
                      {t("stories.tests.write")}
                    </Button>
                  </Tooltip>
                ))}
              {!manual && testCase.testPath !== "" && (
                <Button size="sm" disabled={locked || missing} onClick={() => void store().run(batchId, story.id, [testCase.id])}>
                  <Play size={11} />
                  {t("stories.tests.run")}
                </Button>
              )}
              {!manual && filing?.caseId !== testCase.id && view.repos.length > 0 && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={locked}
                  onClick={() => setFiling({ caseId: testCase.id, projectId: testCase.projectId || ("blocked" in target ? (view.repos[0]?.projectId ?? "") : target.repo.projectId), path: testCase.testPath })}
                >
                  {t(testCase.testPath ? "stories.tests.changeFile" : "stories.tests.setFile")}
                </Button>
              )}
              {failed &&
                (testCase.defectKey ? null : (
                  <Button size="sm" variant="danger-ghost" disabled={locked} onClick={() => setDefectFor(testCase.id)}>
                    <Bug size={11} />
                    {t("stories.tests.reportDefect")}
                  </Button>
                ))}
              {testCase.defectKey && (
                <button
                  type="button"
                  disabled={!testCase.defectUrl}
                  onClick={() => void openExternalUrl(testCase.defectUrl).catch((e: unknown) => pushErrorToast(String(e)))}
                  className={chipClass("bad", "hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cf-accent)]")}
                >
                  <Bug size={10} />
                  {t("stories.tests.defectOpen", { key: testCase.defectKey })}
                  {testCase.defectUrl && <ExternalLink size={9} />}
                </button>
              )}
              <span className="flex-1" />
              <Button size="sm" variant="ghost" disabled={locked} onClick={startEdit}>
                <Pencil size={11} />
                {t("stories.tests.edit")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={locked}
                aria-label={t("stories.tests.delete")}
                title={t("stories.tests.delete")}
                onClick={() =>
                  void confirmAction(t("stories.tests.deleteConfirm", { name: testCase.title })).then((ok) => {
                    if (ok) void store().remove(batchId, story.id, testCase.id);
                  })
                }
              >
                <Trash2 size={11} />
              </Button>
            </>
          )}
        </div>
      </li>
    );
  };

  const defectCase = defectFor ? view.cases.find((c) => c.id === defectFor) : undefined;

  return (
    <Section
      t={t}
      actions={
        <>
          <Tooltip label={t("stories.tests.refreshHint")}>
            <Button size="sm" variant="ghost" aria-label={t("stories.tests.refresh")} disabled={locked} onClick={() => void store().load(batchId, story.id)}>
              <RefreshCw size={11} />
            </Button>
          </Tooltip>
          {generating ? (
            <Button size="sm" onClick={() => void store().stopGenerate(story.id)}>
              <Square size={10} />
              {t("stories.tests.stop")}
            </Button>
          ) : (
            <Tooltip label={t("stories.tests.generateHint")}>
              <Button size="sm" disabled={locked || view.criteria.length === 0} onClick={() => void store().generate(batchId, story.id)}>
                <Sparkles size={11} />
                {t("stories.tests.generate")}
              </Button>
            </Tooltip>
          )}
        </>
      }
    >
      {generating && <AiRunLog runId={generatingRun} running startedAt={generatingSince ?? null} label={t("stories.tests.generating")} />}

      {view.criteria.length === 0 ? (
        <p className="text-[11px] text-[var(--cf-text-muted)]">{t("stories.tests.noCriteria")}</p>
      ) : (
        <>
          {/* The story's coverage, in words: how many criteria stand where, worst news first. */}
          <div className="flex flex-wrap items-center gap-1.5" role="status">
            {view.summary.cases + view.summary.proposed === 0 ? (
              <span className="text-[11px] text-[var(--cf-text-muted)]">{t("stories.tests.noCases")}</span>
            ) : (
              <>
                {parts.map((part) => (
                  <span key={part.state} className={chipClass(STATE_TONE[part.state])}>
                    {t(STATE_LABEL[part.state])}: {part.count}
                  </span>
                ))}
                <span className="text-[11px] text-[var(--cf-text-muted)]">{t("stories.tests.coverageOf", { n: view.summary.criteria })}</span>
              </>
            )}
          </div>

          <RepoLines t={t} view={view} />

          {(proposals.length > 0 || runnable.length > 0 || unwritten.length > 0 || running) && (
            <div className="flex flex-wrap items-center gap-1.5">
              {proposals.length > 0 && (
                <>
                  <span className="text-[11px] text-[var(--cf-text-muted)]">{t("stories.tests.proposedCount", { n: proposals.length })}</span>
                  <Button
                    size="sm"
                    disabled={locked}
                    onClick={() =>
                      void store().decide(
                        batchId,
                        story.id,
                        proposals.map((c) => c.id),
                        true,
                      )
                    }
                  >
                    <Check size={11} />
                    {t("stories.tests.acceptAll")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={locked}
                    onClick={() =>
                      void store().decide(
                        batchId,
                        story.id,
                        proposals.map((c) => c.id),
                        false,
                      )
                    }
                  >
                    {t("stories.tests.discardAll")}
                  </Button>
                </>
              )}
              <span className="flex-1" />
              {unwritten.length > 0 && view.repos.length > 0 && (
                <>
                  <Tooltip label={t("stories.tests.locateHint")}>
                    <Button size="sm" variant="ghost" disabled={locked} onClick={() => void store().locate(batchId, story.id)}>
                      <Search size={11} />
                      {t("stories.tests.locate")}
                    </Button>
                  </Tooltip>
                  {unwritten.length > 1 && (
                    <Tooltip label={t("stories.tests.writeMissingHint")}>
                      <Button size="sm" disabled={locked} onClick={writeMissing}>
                        <Sparkles size={11} />
                        {t("stories.tests.writeMissing")}
                      </Button>
                    </Tooltip>
                  )}
                </>
              )}
              {running ? (
                <>
                  <span className="flex items-center gap-1.5 text-[11px] text-[var(--cf-text-muted)]" role="status">
                    <LoaderCircle size={11} className="animate-spin" />
                    {t("stories.tests.running")}
                  </span>
                  <Button size="sm" onClick={() => void store().stopRun(story.id)}>
                    <Square size={10} />
                    {t("stories.tests.stop")}
                  </Button>
                </>
              ) : (
                runnable.length > 0 && (
                  <Tooltip label={t("stories.tests.runAllHint")}>
                    <Button size="sm" variant="primary" disabled={locked} onClick={() => void store().run(batchId, story.id, [])}>
                      <Play size={11} />
                      {t("stories.tests.runAll")}
                    </Button>
                  </Tooltip>
                )
              )}
            </div>
          )}

          <ol className="space-y-2">
            {grouped.groups.map(({ criterion, cases }) => (
              <li key={criterion.index}>
                <div className="flex items-start gap-1.5">
                  <span className="mt-[3px] w-4 shrink-0 text-right text-[11px] tabular-nums text-[var(--cf-text-muted)]">{criterion.index + 1}</span>
                  <span className="min-w-0 flex-1 text-[12px] leading-snug text-[var(--cf-text)]">{headline(criterion.text) || t("stories.tests.emptyCriterion")}</span>
                  <span className={chipClass(STATE_TONE[criterion.state])}>{t(STATE_LABEL[criterion.state])}</span>
                  <Tooltip label={t("stories.tests.add")}>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={t("stories.tests.add")}
                      disabled={locked}
                      onClick={() => setEditing({ caseId: null, criterionIndex: criterion.index, title: "", steps: "", kind: "manual" })}
                    >
                      <Plus size={11} />
                    </Button>
                  </Tooltip>
                </div>
                {(cases.length > 0 || (editing?.caseId === null && editing.criterionIndex === criterion.index)) && (
                  <ul className="ml-[22px] mt-1 space-y-1.5">
                    {cases.map(renderCase)}
                    {editing?.caseId === null && editing.criterionIndex === criterion.index && <li>{editor}</li>}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        </>
      )}

      {/* Cases whose criterion was removed: they prove nothing until someone says what they are for. */}
      {grouped.orphans.length > 0 && (
        <div>
          <p className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--cf-warning)]">
            <TriangleAlert size={11} />
            {t("stories.tests.orphans")}
          </p>
          <p className="mt-0.5 text-[11px] text-[var(--cf-text-muted)]">{t("stories.tests.orphansHint")}</p>
          <ul className="mt-1 space-y-1.5">{grouped.orphans.map(renderCase)}</ul>
        </div>
      )}

      {defectCase && <StoryDefectDialog batchId={batchId} story={story} testCase={defectCase} criterion={defectCase.criterion !== null ? (criteria[defectCase.criterion] ?? defectCase.criterionText) : defectCase.criterionText} repoName={view.repos.find((r) => r.projectId === defectCase.projectId)?.name ?? ""} onClose={() => setDefectFor(null)} />}
    </Section>
  );
}

function Section({ t, actions, children }: { t: Translate; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-label={t("stories.tests.title")}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <h4 className="text-[11px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]">{t("stories.tests.title")}</h4>
        {actions && <span className="flex items-center gap-1">{actions}</span>}
      </div>
      <div className="space-y-2">{children}</div>
      <p className="mt-1 text-[11px] text-[var(--cf-text-muted)]">{t("stories.tests.hint")}</p>
    </section>
  );
}

/** How each repository of the set tests — said plainly when it is with something CodeFlow cannot run. */
function RepoLines({ t, view }: { t: Translate; view: StoryCases }) {
  if (view.repos.length === 0) return <p className="text-[11px] text-[var(--cf-text-muted)]">{t("stories.tests.repoNone")}</p>;
  const line = (repo: RepoTests): { text: string; warn: boolean } => {
    if (repo.runners.length > 0) {
      const runners = [...new Set(repo.runners.map((runner) => RUNNER_LABEL[runner.kind]))].join(", ");
      return { text: t("stories.tests.repoRuns", { repo: repo.name, runners, sha: repo.sha ? repo.sha.slice(0, 8) : "—", branch: repo.branch || "—" }), warn: false };
    }
    if (repo.other.length > 0) return { text: t("stories.tests.repoOther", { repo: repo.name, other: repo.other.join(", ") }), warn: true };
    return { text: t("stories.tests.repoNoTests", { repo: repo.name }), warn: true };
  };
  return (
    <ul className="space-y-0.5">
      {view.repos.map((repo) => {
        const { text, warn } = line(repo);
        return (
          <li key={repo.projectId} className={`flex items-start gap-1.5 text-[11px] ${warn ? "text-[var(--cf-warning)]" : "text-[var(--cf-text-muted)]"}`}>
            {warn && <TriangleAlert size={11} className="mt-[2px] shrink-0" />}
            <span className="min-w-0">{text}</span>
          </li>
        );
      })}
    </ul>
  );
}

function CaseEditor({
  t,
  edit,
  criteria,
  busy,
  onChange,
  onSave,
  onCancel,
}: {
  t: Translate;
  edit: CaseEdit;
  criteria: string[];
  busy: boolean;
  onChange: (edit: CaseEdit) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="space-y-1.5 rounded-md border border-[var(--cf-accent-line)] px-2 py-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <Select
          size="field"
          value={String(edit.criterionIndex)}
          ariaLabel={t("stories.tests.field.criterion")}
          onChange={(value) => onChange({ ...edit, criterionIndex: Number(value) })}
          options={criteria.map((text, i) => ({ value: String(i), label: `${i + 1}. ${headline(text).slice(0, 70)}` }))}
        />
        <Select
          size="field"
          value={edit.kind}
          ariaLabel={t("stories.tests.field.kind")}
          onChange={(value) => onChange({ ...edit, kind: value as CaseKind })}
          options={CASE_KINDS.map((kind) => ({ value: kind, label: t(KIND_LABEL[kind]) }))}
        />
      </div>
      <input
        autoFocus
        value={edit.title}
        aria-label={t("stories.tests.field.title")}
        placeholder={t("stories.tests.field.title")}
        onChange={(e) => onChange({ ...edit, title: e.target.value })}
        className={fieldClass({ className: "w-full" })}
      />
      <textarea
        value={edit.steps}
        rows={4}
        aria-label={t("stories.tests.field.steps")}
        placeholder={t("stories.tests.field.stepsPlaceholder")}
        onChange={(e) => onChange({ ...edit, steps: e.target.value })}
        className="w-full resize-y rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-2 py-1.5 font-mono text-[11px] leading-relaxed outline-none focus:border-[var(--cf-accent)]"
      />
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t("stories.tests.cancel")}
        </Button>
        <Button size="sm" variant="primary" disabled={busy || edit.title.trim() === ""} onClick={onSave}>
          {t("stories.tests.save")}
        </Button>
      </div>
    </div>
  );
}
