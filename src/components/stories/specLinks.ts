import { flushEdits } from "../../lib/pendingEdits";
import { providerOf } from "../../state/storiesStore";
import { useUiStore } from "../../state/uiStore";
import { useWorkItemReviewStore } from "../../state/workItemReviewStore";
import type { StoryBatch, StoryDraft } from "../../types/domain";

/** «Revisar» on a story that is on the board: opens its item as a review, the one it already had if
 * there is one. */
export async function reviewPublishedStory(batch: StoryBatch, story: StoryDraft): Promise<void> {
  await flushEdits();
  const opened = await useWorkItemReviewStore.getState().openForItem({
    provider: providerOf(batch),
    org: batch.ado_org,
    project: batch.ado_project,
    id: story.work_item_id,
    key: story.work_item_key || undefined,
    url: story.work_item_url || undefined,
  });
  if (opened) useUiStore.getState().setStoriesMode("review");
}
