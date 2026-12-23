import { useDocsStore } from "../../state/docsStore";
import { useStoriesStore } from "../../state/storiesStore";
import { useUiStore } from "../../state/uiStore";
import { useWorkItemReviewStore } from "../../state/workItemReviewStore";
import type { SpecRow } from "./shared/specRow";

/** Opens a line of the list where it was left. */
export function openRow(row: Pick<SpecRow, "kind" | "id">): void {
  const { setStoriesMode } = useUiStore.getState();
  if (row.kind === "batch") {
    setStoriesMode("batches");
    void useStoriesStore.getState().select(row.id);
  } else if (row.kind === "doc") {
    setStoriesMode("wiki");
    void useDocsStore.getState().select(row.id);
  } else {
    setStoriesMode("review");
    void useWorkItemReviewStore.getState().openById(row.id);
  }
}

/** Back to the home screen: closes what is open in each of the three, which writes it first. */
export async function goHome(): Promise<void> {
  await Promise.all([
    useStoriesStore.getState().select(null),
    useDocsStore.getState().select(null),
    useWorkItemReviewStore.getState().closeOpen(),
  ]);
}
