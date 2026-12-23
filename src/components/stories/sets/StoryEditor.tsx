import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  LoaderCircle,
  Plus,
  ScanSearch,
  Trash2,
  TriangleAlert,
  UploadCloud,
} from "lucide-react";
import { RelatedChips } from "../../links/RelatedChips";
import { HIDE } from "../../links/RelatedPanel";
import { ActivePill } from "../../common/ActivePill";
import { buttonClass, iconButtonClass } from "../../common/Button";
import { chipClass, fieldClass, segItemClass, segTrackClass, tabCountClass } from "../../common/recipes";
import { Select } from "../../common/Select";
import { boardLabelKey } from "../../../lib/boardLabel";
import { lintStory } from "../../../lib/gherkin";
import { flushEdits, useAutosave } from "../../../lib/pendingEdits";
import { readNarrative, writeNarrative, type NarrativeFields } from "../../../lib/stories/criterionFields";
import { boardName } from "../../../lib/stories/storyState";
import { coverageBadge } from "../../../lib/stories/testCases";
import { openExternalUrl } from "../../../lib/tauri/commands";
import { useLanguageStore, useT } from "../../../state/languageStore";
import { editsFrom, parseVerdicts, useStoriesStore, type StoryEdits, type StoryPart } from "../../../state/storiesStore";
import { useStoryTestsStore } from "../../../state/storyTestsStore";
import { pushErrorToast } from "../../../state/toastStore";
import type { StoryBatch, StoryDraft } from "../../../types/domain";
import { offerUndo } from "../shared/undo";
import { PRIORITIES, STORY_POINTS } from "../storyStatus";
import { QualityBadge, QualityIssues, VerdictBadge } from "../StoryQualityPanel";
import { StoryEnvironment } from "../StoryEnvironment";
import { StoryTestCases } from "../StoryTestCases";
import { CriterionEditor } from "./CriterionEditor";
import { AREA_CLASS, LabeledField } from "./parts";

function sameEdits(a: StoryEdits, b: StoryEdits): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * One story, whole: what it asks for, how it is known to be done and what proves it.
 *
 * It saves itself a moment after the last key. The copy being edited follows the stored one only
 * while nothing here differs from it, so a check or a publish landing never takes a sentence being
 * typed.
 */
export function StoryEditor({
  batch,
  story,
  index,
  total,
  readOnly,
  onGo,
  onBack,
  onReview,
}: {
  batch: StoryBatch;
  story: StoryDraft;
  index: number;
  total: number;
  readOnly: boolean;
  onGo: (by: 1 | -1) => void;
  onBack: () => void;
  onReview: () => void;
}) {
  const t = useT();
  const store = useStoriesStore.getState;
  const part = useStoriesStore((s) => s.storyPart);
  const [draft, setDraft] = useState<StoryEdits>(() => editsFrom(story));
  const [base, setBase] = useState(story);
  if (base !== story) {
    if (sameEdits(draft, editsFrom(base))) setDraft(editsFrom(story));
    setBase(story);
  }
  useAutosave(draft, sameEdits(draft, editsFrom(story)), (next) => store().saveStory(batch.id, story.id, next));
  const patch = (fields: Partial<StoryEdits>) => setDraft((current) => ({ ...current, ...fields }));

  const published = story.work_item_id > 0;
  const board = t(boardLabelKey(batch.board_provider));
  // From what is on screen: a check that needs no model answers while the text is being written.
  const quality = useMemo(
    () =>
      lintStory({
        ...story,
        title: draft.title,
        narrative: draft.narrative,
        description: draft.description,
        acceptance_criteria: JSON.stringify(draft.acceptanceCriteria),
        priority: draft.priority,
        story_points: draft.storyPoints,
        original_estimate: draft.originalEstimate,
        tags: draft.tags,
        notes: draft.notes,
      }),
    [story, draft],
  );
  // From the stored row: an answer about the text that was sent, dropped when that text changes.
  const verdicts = useMemo(() => parseVerdicts(story.verify_criteria), [story.verify_criteria]);
  const tested = coverageBadge(useStoryTestsStore((s) => s.overview[batch.id]?.[story.id]));

  const [updating, setUpdating] = useState(false);
  const updateBoard = async () => {
    setUpdating(true);
    try {
      await flushEdits();
      await store().updateOnBoard(batch.id, story.id);
    } finally {
      setUpdating(false);
    }
  };

  const criteria = draft.acceptanceCriteria;
  const setCriteria = (next: string[]) => patch({ acceptanceCriteria: next });
  const critId = (at: number) => `crit-${story.id}-${at}`;
  const addCriterion = (at = criteria.length, text = "") => {
    setCriteria([...criteria.slice(0, at), text, ...criteria.slice(at)]);
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(`#${CSS.escape(critId(at))} textarea[data-first]`)?.focus());
  };
  const removeCriterion = (at: number) => {
    const text = criteria[at];
    setCriteria(criteria.filter((_, i) => i !== at));
    // Through the store, not this component: the card outlives the story being on screen.
    offerUndo(t("stories.criterionRemoved"), async () => {
      await flushEdits();
      const now = store().storiesFor(batch.id).find((s) => s.id === story.id);
      if (!now) return;
      const edits = editsFrom(now);
      const back = [...edits.acceptanceCriteria.slice(0, at), text, ...edits.acceptanceCriteria.slice(at)];
      await store().saveStory(batch.id, story.id, { ...edits, acceptanceCriteria: back });
    });
  };

  const parts: { id: StoryPart; label: string; count?: number | string }[] = [
    { id: "story", label: t("stories.partStory") },
    { id: "criteria", label: t("stories.partCriteria"), count: criteria.length },
    { id: "tests", label: t("stories.partTests"), count: tested ? `${tested.passing}/${tested.criteria}` : undefined },
  ];

  return (
    <div className="mx-auto w-full max-w-[860px] space-y-3.5 px-4 py-3">
      <div className="flex flex-wrap items-center gap-1">
        <button type="button" onClick={onBack} title={t("stories.backToList")} aria-label={t("stories.backToList")} className={iconButtonClass({ className: "@2xl/set:hidden" })}>
          <ArrowLeft size={15} />
        </button>
        <span className="mr-auto flex min-w-0 items-center gap-1.5 text-[12px] tabular-nums text-[var(--cf-text-muted)]">
          {t("stories.positionOf", { n: index + 1, total })}
          <VerdictBadge status={story.verify_status} at={story.verified_at} />
          <QualityBadge quality={quality} />
        </span>
        {published && (
          <>
            <button
              type="button"
              onClick={() => void openExternalUrl(story.work_item_url).catch((e: unknown) => pushErrorToast(String(e)))}
              title={t("stories.openWorkItem", { id: boardName(story) })}
              className={buttonClass({ variant: "ghost", size: "sm", className: "text-[var(--cf-success)]" })}
            >
              <ExternalLink size={12} />
              {boardName(story)}
            </button>
            {story.board_state && (
              <span
                title={t("stories.boardStateHint", { when: story.board_state_at ? new Date(story.board_state_at).toLocaleString() : "" })}
                className={chipClass("neutral")}
              >
                {story.board_state}
              </span>
            )}
            <button type="button" onClick={onReview} title={t("stories.reviewStoryHint")} className={buttonClass({ variant: "secondary", size: "sm" })}>
              <ScanSearch size={12} />
              {t("stories.reviewStory")}
            </button>
          </>
        )}
        <button type="button" disabled={index === 0} onClick={() => onGo(-1)} title={t("stories.previousStory")} aria-label={t("stories.previousStory")} className={iconButtonClass({})}>
          <ChevronLeft size={15} />
        </button>
        <button type="button" disabled={index >= total - 1} onClick={() => onGo(1)} title={t("stories.nextStory")} aria-label={t("stories.nextStory")} className={iconButtonClass({})}>
          <ChevronRight size={15} />
        </button>
        <button
          type="button"
          disabled={readOnly}
          onClick={() => void store().removeStory(batch.id, story.id)}
          title={t(published ? "stories.deleteStoryPublished" : "stories.deleteStory", { board })}
          aria-label={t("stories.deleteStory")}
          className={iconButtonClass({})}
        >
          <Trash2 size={14} />
        </button>
      </div>

      {story.status === "error" && story.last_error && (
        <p role="alert" className="flex items-start gap-1.5 rounded-lg bg-[color-mix(in_oklab,var(--cf-danger)_9%,transparent)] px-2.5 py-2 text-[12px] leading-snug text-[var(--cf-danger)]">
          <TriangleAlert size={13} className="mt-[2px] shrink-0" />
          <span className="min-w-0 break-words">{story.last_error}</span>
        </p>
      )}

      {published && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 basis-60 text-[12px] leading-snug text-[var(--cf-text-muted)]">{t("stories.editPublishedHint", { board })}</p>
          <button
            type="button"
            disabled={updating || readOnly}
            onClick={() => void updateBoard()}
            title={t("stories.updateOnBoardHint")}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {updating ? <LoaderCircle size={12} className="animate-spin" /> : <UploadCloud size={12} />}
            {t("stories.updateOnBoard")}
          </button>
        </div>
      )}

      <input
        id={`story-title-${story.id}`}
        value={draft.title}
        readOnly={readOnly}
        onChange={(e) => patch({ title: e.target.value })}
        placeholder={t("stories.fieldTitlePlaceholder")}
        aria-label={t("stories.fieldTitle")}
        className={fieldClass({ className: "h-9 w-full text-[15px] font-semibold" })}
      />

      <div role="group" aria-label={t("stories.parts")} className={segTrackClass()}>
        {parts.map(({ id, label, count }) => (
          <button key={id} type="button" aria-pressed={part === id} onClick={() => store().setStoryPart(id)} className={segItemClass(part === id)}>
            {part === id && <ActivePill layoutId="cf-story-part-pill" variant="raised" />}
            <span className="relative flex items-center gap-1.5">
              {label}
              {count !== undefined && <span className={tabCountClass}>{count}</span>}
            </span>
          </button>
        ))}
      </div>

      {part === "story" && (
        <div className="space-y-3.5">
          <Narrative text={draft.narrative} readOnly={readOnly} onChange={(narrative) => patch({ narrative })} />

          <LabeledField label={t("stories.fieldDescription")}>
            <textarea
              value={draft.description}
              rows={5}
              readOnly={readOnly}
              onChange={(e) => patch({ description: e.target.value })}
              placeholder={t("stories.descriptionPlaceholder")}
              aria-label={t("stories.fieldDescription")}
              className={AREA_CLASS}
            />
          </LabeledField>

          <fieldset disabled={readOnly} className="grid grid-cols-2 gap-x-3 gap-y-2.5 @3xl:grid-cols-4">
            <LabeledField label={t("stories.fieldPriority")}>
              <Select
                size="field"
                value={String(draft.priority)}
                ariaLabel={t("stories.fieldPriority")}
                onChange={(value) => patch({ priority: Number(value) })}
                options={PRIORITIES.map((p) => ({ value: String(p.value), label: t(p.labelKey) }))}
              />
            </LabeledField>
            <LabeledField label={t("stories.fieldPoints")}>
              <Select
                size="field"
                value={String(draft.storyPoints)}
                ariaLabel={t("stories.fieldPoints")}
                onChange={(value) => patch({ storyPoints: Number(value) })}
                options={STORY_POINTS.map((points) => ({
                  value: String(points),
                  label: points === 0 ? t("stories.pointsUnset") : String(points),
                }))}
              />
            </LabeledField>
            <LabeledField label={t("stories.fieldEstimate")} hint={t("stories.fieldEstimateHint")}>
              <Hours value={draft.originalEstimate} onChange={(originalEstimate) => patch({ originalEstimate })} />
            </LabeledField>
            <LabeledField label={t("stories.fieldTags")} hint={t("stories.fieldTagsHint")}>
              <input value={draft.tags} onChange={(e) => patch({ tags: e.target.value })} aria-label={t("stories.fieldTags")} className={fieldClass({ className: "w-full" })} />
            </LabeledField>
          </fieldset>

          <LabeledField label={t("stories.fieldNotes")} hint={t("stories.fieldNotesHint")}>
            <textarea
              value={draft.notes}
              rows={2}
              readOnly={readOnly}
              onChange={(e) => patch({ notes: e.target.value })}
              aria-label={t("stories.fieldNotes")}
              className={AREA_CLASS}
            />
          </LabeledField>

          {/* A story nobody has written yet is missing everything; saying so line by line is noise. */}
          {(draft.title.trim() || draft.narrative.trim()) && <QualityIssues quality={quality} />}

          <div className="space-y-2 border-t border-[var(--cf-border)] pt-3">
            <StoryEnvironment storyId={story.id} title={draft.title} workspaceId={batch.workspace_id} projectId={batch.project_id} />
            <RelatedChips target={`story:${story.id}`} workspaceId={batch.workspace_id} hide={HIDE.storySandbox} />
          </div>
        </div>
      )}

      {part === "criteria" && (
        <div className="space-y-2.5">
          {story.verify_summary && <p className="text-[12px] leading-snug text-[var(--cf-text-muted)]">{story.verify_summary}</p>}
          {criteria.length === 0 && <p className="text-[12.5px] text-[var(--cf-text-muted)]">{t("stories.noCriteriaBoard")}</p>}
          {criteria.map((text, at) => (
            <CriterionEditor
              key={at}
              id={critId(at)}
              index={at}
              text={text}
              readOnly={readOnly}
              quality={quality}
              verdict={verdicts[at]}
              onChange={(next) => setCriteria(criteria.map((c, i) => (i === at ? next : c)))}
              onDuplicate={() => addCriterion(at + 1, text)}
              onRemove={() => removeCriterion(at)}
            />
          ))}
          {!readOnly && (
            <button type="button" onClick={() => addCriterion()} className={buttonClass({ variant: "secondary" })}>
              <Plus size={13} />
              {t("stories.addCriterion")}
            </button>
          )}
        </div>
      )}

      {part === "tests" && <StoryTestCases batchId={batch.id} story={story} />}
    </div>
  );
}

/** «Como …, quiero …, para …» as three boxes; a sentence written some other way stays a sentence. */
function Narrative({ text, readOnly, onChange }: { text: string; readOnly: boolean; onChange: (text: string) => void }) {
  const t = useT();
  const language = useLanguageStore((s) => s.language);
  const [fields, setFields] = useState<NarrativeFields | null>(() => readNarrative(text, language));
  const [seen, setSeen] = useState(text);
  if (text !== seen) {
    setSeen(text);
    if (!fields || writeNarrative(fields) !== text) setFields(readNarrative(text, language));
  }
  if (!fields) {
    return (
      <LabeledField label={t("stories.fieldNarrative")} hint={t("stories.fieldNarrativeHint")}>
        <textarea value={text} rows={2} readOnly={readOnly} onChange={(e) => onChange(e.target.value)} aria-label={t("stories.fieldNarrative")} className={AREA_CLASS} />
      </LabeledField>
    );
  }
  const patch = (change: Partial<NarrativeFields>) => {
    const next = { ...fields, ...change };
    setFields(next);
    onChange(writeNarrative(next));
  };
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2.5 gap-y-1.5">
      {(["who", "what", "why"] as const).map((name, at) => (
        <div key={name} className="contents">
          <span className="text-[12.5px] text-[var(--cf-text-muted)]">{fields.words[at]}</span>
          <input
            value={fields[name]}
            readOnly={readOnly}
            onChange={(e) => patch({ [name]: e.target.value })}
            placeholder={t(name === "who" ? "stories.whoPlaceholder" : name === "what" ? "stories.whatPlaceholder" : "stories.whyPlaceholder")}
            aria-label={fields.words[at]}
            className={fieldClass({ className: "w-full" })}
          />
        </div>
      ))}
    </div>
  );
}

/** Hours, typed: a half-written «1.» is not yet a number, so the text is kept as it is typed. */
function Hours({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const t = useT();
  const [text, setText] = useState(value > 0 ? String(value) : "");
  useEffect(() => {
    setText((now) => ((Number(now.replace(",", ".")) || 0) === value ? now : value > 0 ? String(value) : ""));
  }, [value]);
  return (
    <input
      inputMode="decimal"
      value={text}
      placeholder={t("stories.pointsUnset")}
      aria-label={t("stories.fieldEstimate")}
      onChange={(e) => {
        const next = e.target.value.replace(/[^\d.,]/g, "");
        setText(next);
        onChange(Math.max(0, Number(next.replace(",", ".")) || 0));
      }}
      className={fieldClass({ className: "w-full tabular-nums" })}
    />
  );
}
