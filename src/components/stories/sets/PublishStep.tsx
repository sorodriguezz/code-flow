import { useEffect, useState } from "react";
import { CircleCheck, ExternalLink, Pencil, RefreshCw, ScanSearch } from "lucide-react";
import { buttonClass, iconButtonClass } from "../../common/Button";
import { Checkbox } from "../../common/Checkbox";
import { boardLabelKey } from "../../../lib/boardLabel";
import { boardName, storyGap } from "../../../lib/stories/storyState";
import { openExternalUrl, storyBatchBoardStates } from "../../../lib/tauri/commands";
import { useT } from "../../../state/languageStore";
import { isPublishable, useStoriesStore } from "../../../state/storiesStore";
import { pushErrorToast, useToastStore } from "../../../state/toastStore";
import type { StoryBatch, StoryDraft } from "../../../types/domain";
import { ROWS_CLASS, StepPage, StepSection } from "./parts";
import { TargetFields } from "./TargetFields";

const NONE: StoryDraft[] = [];
const NO_IDS: string[] = [];

/** Where the stories go, and exactly which ones: each with what the board may object to, before it
 * does, and with what it answered, after. */
export function PublishStep({ batch, busy, onReview }: { batch: StoryBatch; busy: boolean; onReview: (story: StoryDraft) => void }) {
  const t = useT();
  const store = useStoriesStore.getState;
  const stories = useStoriesStore((s) => s.storiesByBatch[batch.id]) ?? NONE;
  const selected = useStoriesStore((s) => s.selectionByBatch[batch.id]) ?? NO_IDS;
  const progress = useStoriesStore((s) => s.publishProgress[batch.id]);
  const duplicates = useStoriesStore((s) => s.duplicatesByBatch[batch.id]);
  const [readingStates, setReadingStates] = useState(false);
  const board = t(boardLabelKey(batch.board_provider));
  const pending = stories.filter((story) => story.work_item_id === 0);
  const ready = isPublishable(batch);

  // What is on the board already, asked once per destination and set of stories rather than at the
  // moment of publishing, when it could only be a question in the way.
  const question = ready ? [batch.board_provider, batch.ado_org, batch.ado_project, ...pending.map((s) => s.id)].join("|") : "";
  useEffect(() => {
    if (!question || busy) return;
    void useStoriesStore.getState().findDuplicates(batch.id);
    // Not on `busy`: a publish ending changes what is pending, which asks again by itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [question, batch.id]);

  const readStates = async () => {
    setReadingStates(true);
    try {
      const states = await storyBatchBoardStates(batch.id);
      await store().loadBatch(batch.id);
      const failed = states.filter((s) => s.error);
      if (failed.length > 0) pushErrorToast(t("stories.statesFailed", { n: failed.length, error: failed[0].error ?? "" }));
      else useToastStore.getState().pushToast(t("stories.statesRead", { n: states.length }), "success");
    } catch (e: unknown) {
      pushErrorToast(String(e));
    } finally {
      setReadingStates(false);
    }
  };

  const edit = (story: StoryDraft) => {
    store().openStory(batch.id, story.id);
    const gap = storyGap(story);
    store().setStoryPart(gap === "stories.gapCriteria" || gap === "stories.gapHalfCriterion" ? "criteria" : "story");
    store().setStep(batch.id, "stories");
  };

  return (
    <StepPage>
      <TargetFields batchId={batch.id} disabled={busy} />

      <StepSection
        title={t("stories.whatGoes")}
        action={
          progress ? (
            <span role="status" className="text-[12px] tabular-nums text-[var(--cf-text-muted)]">
              {t("stories.publishProgress", { done: progress.done, total: progress.total })}
            </span>
          ) : (
            <span className="flex items-center gap-1">
              {stories.some((story) => story.work_item_url) && (
                <button type="button" disabled={readingStates || busy} onClick={() => void readStates()} title={t("stories.readStatesHint")} className={buttonClass({ variant: "ghost", size: "sm" })}>
                  <RefreshCw size={12} className={readingStates ? "animate-spin" : ""} />
                  {t("stories.readStates")}
                </button>
              )}
              {pending.length > 0 && (
                <button type="button" disabled={busy} onClick={() => store().selectAll(batch.id, selected.length !== pending.length)} className={buttonClass({ variant: "ghost", size: "sm" })}>
                  {t(selected.length === pending.length ? "stories.untickAll" : "stories.tickAll")}
                </button>
              )}
            </span>
          )
        }
      >
        {stories.length === 0 ? (
          <p className="text-[12.5px] text-[var(--cf-text-muted)]">{t("stories.nothingToPublish")}</p>
        ) : (
          <ul className={ROWS_CLASS}>
            {stories.map((story) => {
              const published = story.work_item_id > 0;
              const gap = storyGap(story);
              const twin = duplicates?.[story.id];
              return (
                <li key={story.id} className="flex items-start gap-2.5 px-3 py-2">
                  <span className="mt-[2px] flex h-4 w-4 shrink-0 items-center justify-center">
                    {published ? (
                      <CircleCheck size={15} className="text-[var(--cf-success)]" />
                    ) : (
                      <Checkbox checked={selected.includes(story.id)} disabled={busy} onChange={() => store().toggleSelected(batch.id, story.id)} />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-[13px] leading-snug text-[var(--cf-text)]">{story.title || t("stories.untitledStory")}</p>
                    {published ? (
                      <p className="text-[12px] text-[var(--cf-success)]">
                        {boardName(story)}
                        {story.board_state && ` · ${story.board_state}`}
                      </p>
                    ) : story.status === "error" && story.last_error ? (
                      <p role="alert" className="break-words text-[12px] leading-snug text-[var(--cf-danger)]">{story.last_error}</p>
                    ) : twin ? (
                      <p className="break-words text-[12px] leading-snug text-[var(--cf-warning)]">{t("stories.looksLike", { item: twin })}</p>
                    ) : gap ? (
                      <p className="text-[12px] text-[var(--cf-warning)]">{t(gap)}</p>
                    ) : null}
                  </div>
                  {published ? (
                    <>
                      <button type="button" onClick={() => onReview(story)} title={t("stories.reviewStoryHint")} aria-label={t("stories.reviewStory")} className={iconButtonClass({ size: "xs" })}>
                        <ScanSearch size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void openExternalUrl(story.work_item_url).catch((e: unknown) => pushErrorToast(String(e)))}
                        title={t("stories.openInBoards", { board })}
                        aria-label={t("stories.openInBoards", { board })}
                        className={iconButtonClass({ size: "xs" })}
                      >
                        <ExternalLink size={13} />
                      </button>
                    </>
                  ) : (
                    <button type="button" disabled={busy} onClick={() => edit(story)} title={t("stories.editStory")} aria-label={t("stories.editStory")} className={iconButtonClass({ size: "xs" })}>
                      <Pencil size={13} />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </StepSection>
    </StepPage>
  );
}
