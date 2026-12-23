import { useCallback, useEffect, useMemo, useState } from "react";
import { CircleAlert, CloudUpload, Loader2, RefreshCw, TriangleAlert } from "lucide-react";
import { ApiModal, GhostButton } from "../../api/ApiModal";
import { buttonClass } from "../../common/Button";
import { Checkbox } from "../../common/Checkbox";
import { boardLabelKey } from "../../../lib/boardLabel";
import { collapseUnchanged, diffLines } from "../../../lib/textDiff";
import { htmlToText } from "../../../lib/workItemHtml";
import {
  PUBLISH_PARTS,
  changedParts,
  criterionText,
  hasPart,
  isRewrite,
  mergedCriteria,
  stagedOf,
  type PublishPart,
} from "../../../lib/workItemReview";
import { useT } from "../../../state/languageStore";
import { kindOf, useWorkItemReviewStore } from "../../../state/workItemReviewStore";
import type { TranslationKey } from "../../../lib/i18n/translations";
import { counted, review } from "./parts";

const CHANGED: Record<PublishPart, TranslationKey> = {
  description: "rev.changedDescription",
  criteria: "rev.changedCriteria",
  tasks: "rev.changedTasks",
};

const TITLE: Record<PublishPart, TranslationKey> = {
  description: "huReview.tab_description",
  criteria: "huReview.tab_criteria",
  tasks: "huReview.tab_tasks",
};

/** Old text to new, by lines: what goes is struck, what comes is tinted. */
function Diff({ before, after }: { before: string; after: string }) {
  const lines = useMemo(() => {
    if (!before.trim()) return after.split("\n").map((text) => ({ kind: "added" as const, text }));
    if (!after.trim()) return before.split("\n").map((text) => ({ kind: "removed" as const, text }));
    return collapseUnchanged(diffLines(before, after), 1);
  }, [before, after]);
  return (
    <div className="max-h-72 overflow-y-auto rounded-md border border-[var(--cf-border)] py-1 text-[12.5px] leading-relaxed">
      {lines.map((line, at) =>
        line === null ? (
          <div key={at} aria-hidden className="px-2.5 text-[var(--cf-text-faint)]">
            …
          </div>
        ) : line.kind === "added" ? (
          <ins
            key={at}
            className="block whitespace-pre-wrap break-words bg-[color-mix(in_oklab,var(--cf-success)_11%,transparent)] px-2.5 no-underline"
          >
            {line.text || " "}
          </ins>
        ) : line.kind === "removed" ? (
          <del
            key={at}
            className="block whitespace-pre-wrap break-words bg-[color-mix(in_oklab,var(--cf-danger)_9%,transparent)] px-2.5 text-[var(--cf-text-muted)]"
          >
            {line.text || " "}
          </del>
        ) : (
          <div key={at} className="whitespace-pre-wrap break-words px-2.5 text-[var(--cf-text-muted)]">
            {line.text || " "}
          </div>
        ),
      )}
    </div>
  );
}

/**
 * What is about to change on the board, part by part, before it does.
 *
 * The item is read again on opening. A part somebody changed there meanwhile is said, and replacing
 * it takes the red button. What lands leaves the dialog, so after a failure it holds what is left.
 */
export function PublishDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const item = useWorkItemReviewStore((s) => s.item);
  const provider = useWorkItemReviewStore((s) => s.provider);
  const criteria = useWorkItemReviewStore((s) => s.criteria);
  const proposedDescription = useWorkItemReviewStore((s) => s.proposedDescription);
  const proposedCriteria = useWorkItemReviewStore((s) => s.proposedCriteria);
  const proposedTasks = useWorkItemReviewStore((s) => s.proposedTasks);
  const removedCriteria = useWorkItemReviewStore((s) => s.removedCriteria);
  const boardNow = useWorkItemReviewStore((s) => s.boardNow);
  const publishing = useWorkItemReviewStore((s) => s.publishing);
  const errors = useWorkItemReviewStore((s) => s.publishErrors);

  const [left, setLeft] = useState<PublishPart[]>([]);
  const [checking, setChecking] = useState(true);
  const [checkError, setCheckError] = useState("");
  const [bringing, setBringing] = useState(false);

  const check = useCallback(() => {
    setChecking(true);
    setCheckError("");
    void review()
      .checkBoard()
      .catch((e: unknown) => setCheckError(String(e)))
      .finally(() => setChecking(false));
  }, []);
  useEffect(check, [check]);

  if (!item) return null;
  const staged = stagedOf({ criteria, proposedDescription, proposedCriteria, proposedTasks, removedCriteria });
  const waiting = PUBLISH_PARTS.filter((part) => hasPart(staged, part));
  const total = mergedCriteria(criteria, staged.criteria, staged.removed).length;
  const blocked = (part: PublishPart) => part === "criteria" && total === 0;
  const parts = waiting.filter((part) => !left.includes(part) && !blocked(part));
  const changed = boardNow ? changedParts(item, boardNow) : [];
  // Tasks are added, so only the other two can overwrite somebody's change.
  const overwrites = parts.some((part) => part !== "tasks" && changed.includes(part));

  const bug = kindOf(item.work_item_type) === "bug";
  const there = boardNow ?? item;
  const before = htmlToText(bug ? there.repro_steps_html : there.description_html);
  const busy = publishing !== null;

  const publish = async () => {
    if ((await review().publish(parts, overwrites)) !== "published") return;
    onClose();
  };
  const bring = async () => {
    setBringing(true);
    await review().bringBoard();
    setBringing(false);
  };

  const heading = (part: PublishPart) =>
    part === "tasks"
      ? counted(t, staged.tasks.length, "rev.newTask", "rev.newTasks")
      : t(part === "description" && bug ? "huReview.fieldRepro" : TITLE[part]);

  return (
    <ApiModal
      icon={CloudUpload}
      title={t("rev.publishTitle", { ref: item.key || `#${item.id}` })}
      subtitle={t(boardLabelKey(provider))}
      width="max-w-2xl"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          {checking && (
            <span role="status" className="flex items-center gap-1.5 text-[12px] text-[var(--cf-text-muted)]">
              <Loader2 size={12} className="animate-spin" />
              {t("rev.checking")}
            </span>
          )}
          <span className="ml-auto flex items-center gap-2">
            <GhostButton onClick={onClose} disabled={busy}>
              {t("common.cancel")}
            </GhostButton>
            <button
              type="button"
              disabled={busy || checking || bringing || parts.length === 0}
              onClick={() => void publish()}
              className={buttonClass({ variant: overwrites ? "danger" : "primary" })}
            >
              {busy ? <Loader2 size={13} className="animate-spin" /> : <CloudUpload size={13} />}
              {t(overwrites ? "rev.overwrite" : "rev.publish")}
            </button>
          </span>
        </>
      }
    >
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
        {checkError && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-[12.5px] text-[var(--cf-text)]">
            <CircleAlert size={14} className="shrink-0 text-[var(--cf-danger)]" />
            <span className="min-w-40 flex-1 break-words">{t("rev.checkFailed", { error: checkError })}</span>
            <button type="button" onClick={check} className={buttonClass({ variant: "secondary", size: "sm" })}>
              {t("spec.retry")}
            </button>
          </div>
        )}
        {changed.length > 0 && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 rounded-lg bg-[color-mix(in_oklab,var(--cf-warning)_12%,transparent)] px-3 py-2 text-[12.5px] text-[var(--cf-text)]"
          >
            <TriangleAlert size={14} className="shrink-0 text-[var(--cf-warning)]" />
            <span className="min-w-40 flex-1">{changed.map((part) => t(CHANGED[part])).join(" ")}</span>
            <button
              type="button"
              disabled={busy || bringing}
              onClick={() => void bring()}
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              <RefreshCw size={12} className={bringing ? "animate-spin" : ""} />
              {t("rev.bring")}
            </button>
          </div>
        )}
        {waiting.length === 0 && <p className="text-[12.5px] text-[var(--cf-text-muted)]">{t("rev.nothingStaged")}</p>}

        {waiting.map((part) => (
          <section key={part} className="space-y-2">
            <label className="flex flex-wrap items-center gap-2 text-[13px]">
              <Checkbox
                checked={!left.includes(part) && !blocked(part)}
                disabled={busy || blocked(part)}
                onChange={(on) => setLeft((held) => (on ? held.filter((each) => each !== part) : [...held, part]))}
              />
              <b className="font-semibold text-[var(--cf-text)]">{heading(part)}</b>
              {part === "criteria" && total > 0 && (
                <span className="text-[12px] text-[var(--cf-text-muted)]">{counted(t, total, "rev.totalOne", "rev.totalMany")}</span>
              )}
              {publishing === part && <Loader2 size={12} className="animate-spin text-[var(--cf-text-muted)]" />}
            </label>
            {blocked(part) && <p className="text-[12px] text-[var(--cf-warning)]">{t("rev.noCriteriaLeft")}</p>}
            {errors[part] && (
              <p role="alert" className="flex items-start gap-1.5 break-words text-[12px] leading-snug text-[var(--cf-danger)]">
                <CircleAlert size={12} className="mt-[2px] shrink-0" />
                <span className="min-w-0">{errors[part]}</span>
              </p>
            )}

            {part === "description" && <Diff before={before} after={staged.description ?? ""} />}
            {part === "criteria" && (
              <>
                {staged.criteria.map((criterion) => (
                  <Diff
                    key={criterion.id}
                    before={isRewrite(criterion, criteria.length) ? criteria[criterion.replaces - 1] : ""}
                    after={criterionText(criterion).trim()}
                  />
                ))}
                {staged.removed.map((at) => (
                  <Diff key={at} before={criteria[at]} after="" />
                ))}
              </>
            )}
            {part === "tasks" && (
              <ul className="space-y-1 text-[12.5px]">
                {staged.tasks.map((task) => (
                  <li key={task.id} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="min-w-0 break-words text-[var(--cf-text)]">{task.title.trim()}</span>
                    <span className="shrink-0 text-[12px] text-[var(--cf-text-muted)]">
                      {[
                        t(task.kind === "qa" ? "huReview.qaTask" : "huReview.devTask"),
                        task.estimate_hours > 0 && `${task.estimate_hours} h`,
                      ]
                        .filter(Boolean)
                        .join(", ")}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </ApiModal>
  );
}
