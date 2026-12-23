import { useMemo } from "react";
import { stagedCount, stagedOf } from "../../../lib/workItemReview";
import { useT } from "../../../state/languageStore";
import { useUiStore } from "../../../state/uiStore";
import {
  isSessionRunning,
  payloadOf,
  reviewedOf,
  useWorkItemReviewStore,
  type ReviewStatus,
} from "../../../state/workItemReviewStore";
import type { WorkItemReviewRow } from "../../../types/domain";
import type { SpecRow } from "../shared/specRow";

interface Facts {
  title: string;
  ref: string;
  status: ReviewStatus;
  waiting: number;
  published: boolean;
}

/** A row is replaced when it is saved, never changed, so what it says is worked out once. */
const facts = new WeakMap<WorkItemReviewRow, Facts>();

function factsOf(row: WorkItemReviewRow): Facts {
  const known = facts.get(row);
  if (known) return known;
  const payload = payloadOf(row) ?? {};
  const status = payload.status ?? "open";
  const read: Facts = {
    title: row.title,
    ref: payload.item?.key || payload.itemKey || `#${row.work_item_id}`,
    status,
    waiting: status === "open" ? stagedCount(stagedOf(reviewedOf(payload))) : 0,
    published: status === "published" || Object.keys(payload.published ?? {}).length > 0,
  };
  facts.set(row, read);
  return read;
}

function openReview(id: string): void {
  useUiStore.getState().setStoriesMode("review");
  void useWorkItemReviewStore.getState().openById(id);
}

/** The reviews of the workspace as lines of the list, newest first. */
export function useReviewRows(): SpecRow[] {
  const t = useT();
  const history = useWorkItemReviewStore((s) => s.history);
  const runs = useWorkItemReviewStore((s) => s.runsBySession);
  // The open one from the screen: its row is only as new as its last save, and may not exist yet.
  const openId = useWorkItemReviewStore((s) => (s.item ? s.sessionId : ""));
  const title = useWorkItemReviewStore((s) => s.title);
  const ref = useWorkItemReviewStore((s) => (s.item ? s.item.key || s.itemKey || `#${s.item.id}` : ""));
  const status = useWorkItemReviewStore((s) => s.status);
  const waiting = useWorkItemReviewStore((s) => (s.item && s.status === "open" ? stagedCount(stagedOf(s)) : 0));
  const published = useWorkItemReviewStore((s) => s.status === "published" || Object.keys(s.published).length > 0);
  const readAt = useWorkItemReviewStore((s) => s.readAt);

  return useMemo(() => {
    const line = (id: string, when: string, is: Facts): SpecRow => {
      const row = { kind: "review" as const, id, title: is.title, ref: is.ref, when };
      if (isSessionRunning(runs, id)) return { ...row, state: t("huReview.statusWorking"), tone: "running" };
      if (is.status !== "open") return { ...row, state: t(is.published ? "rev.stateClosedPublished" : "huReview.statusClosed") };
      if (is.waiting > 0) {
        return {
          ...row,
          state: t("rev.stateWaiting", { n: is.waiting }),
          tone: "due",
          todo: { label: t("rev.publish"), open: () => openReview(id) },
        };
      }
      return { ...row, state: t(is.published ? "huReview.statusPublished" : "rev.stateNothing") };
    };
    const live: Facts = { title, ref, status, waiting, published };
    const rows = history.map((row) => line(row.id, row.updated_at, row.id === openId ? live : factsOf(row)));
    if (openId && !history.some((row) => row.id === openId)) rows.push(line(openId, readAt, live));
    return rows.sort((a, b) => Date.parse(b.when) - Date.parse(a.when));
  }, [history, runs, openId, title, ref, status, waiting, published, readAt, t]);
}
