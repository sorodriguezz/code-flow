import { useMemo } from "react";
import { counted } from "../../lib/stories/counted";
import { useT } from "../../state/languageStore";
import { unanswered, useStoriesStore, type StoryStep } from "../../state/storiesStore";
import { useUiStore } from "../../state/uiStore";
import type { SpecRow } from "./shared/specRow";

function openSet(id: string, step?: StoryStep): void {
  useUiStore.getState().setStoriesMode("batches");
  if (step) useStoriesStore.getState().setStep(id, step);
  void useStoriesStore.getState().select(id);
}

/** The sets of the workspace as lines of the list, newest first. */
export function useSetRows(): SpecRow[] {
  const t = useT();
  const batches = useStoriesStore((s) => s.batches);
  const loaded = useStoriesStore((s) => s.storiesByBatch);
  const counts = useStoriesStore((s) => s.counts);
  const generating = useStoriesStore((s) => s.runByBatch);
  const checking = useStoriesStore((s) => s.verifyRunByBatch);
  const publishing = useStoriesStore((s) => s.publishingByBatch);
  return useMemo(
    () =>
      batches.map((batch): SpecRow => {
        const row = { kind: "batch" as const, id: batch.id, title: batch.title || t("stories.untitled"), when: batch.updated_at };
        if (generating[batch.id]) return { ...row, state: t("stories.stateGenerating"), tone: "running" };
        if (checking[batch.id]) return { ...row, state: t("stories.stateChecking"), tone: "running" };
        if (publishing[batch.id]) return { ...row, state: t("stories.publishing"), tone: "running" };
        const stories = loaded[batch.id];
        const total = stories?.length ?? counts[batch.id]?.stories ?? 0;
        const out = stories?.filter((s) => s.work_item_id > 0).length ?? counts[batch.id]?.published ?? 0;
        const failed = stories?.filter((s) => s.work_item_id === 0 && s.status === "error").length ?? counts[batch.id]?.failed ?? 0;
        if (batch.status === "error") {
          return { ...row, state: t("stories.stateFailed"), tone: "error", todo: { label: t("stories.todoSee"), open: () => openSet(batch.id) } };
        }
        if (total === 0) {
          return { ...row, state: t("stories.stateReady"), todo: { label: t("stories.generate"), open: () => openSet(batch.id, "source") } };
        }
        if (failed > 0) {
          return { ...row, state: t("stories.stateFailedN", { n: failed }), tone: "error", todo: { label: t("stories.todoRetry"), open: () => openSet(batch.id, "publish") } };
        }
        const left = total - out;
        if (left === 0) return { ...row, state: t("stories.stateAllOut", { n: total }) };
        const questions = unanswered(batch).length;
        if (questions > 0) {
          return {
            ...row,
            state: `${counted(t, "stories.countStories", left)} · ${counted(t, "stories.questionsN", questions)}`,
            tone: "due",
            todo: { label: t("stories.todoAnswer"), open: () => openSet(batch.id, "questions") },
          };
        }
        return { ...row, state: t("stories.stateToPublish", { n: left }), todo: { label: t("stories.todoPublish"), open: () => openSet(batch.id, "publish") } };
      }),
    [batches, loaded, counts, generating, checking, publishing, t],
  );
}
