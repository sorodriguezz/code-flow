import { Info } from "lucide-react";
import { ApiModal } from "../../api/ApiModal";
import { htmlToText } from "../../../lib/workItemHtml";
import { useT } from "../../../state/languageStore";
import { effortLabel, kindOf, useWorkItemReviewStore } from "../../../state/workItemReviewStore";

/** The rest of what the board says about the item, which the page has no room to repeat. */
export function ItemDetailsDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const item = useWorkItemReviewStore((s) => s.item);
  const readAt = useWorkItemReviewStore((s) => s.readAt);
  if (!item) return null;
  const system = kindOf(item.work_item_type) === "bug" ? htmlToText(item.system_info_html).trim() : "";
  const rows = [
    [t("huReview.fieldState"), item.state],
    [t("huReview.fieldType"), item.work_item_type],
    [t("huReview.fieldEffort"), effortLabel(item) || t("huReview.effortUnset")],
    [t("huReview.fieldProject"), item.team_project],
    [t("huReview.fieldArea"), item.area_path],
    [t("huReview.fieldIteration"), item.iteration_path],
    [t("huReview.fieldTags"), item.tags],
    [t("huReview.fieldSystemInfo"), system],
    [t("rev.readAt"), readAt && new Date(readAt).toLocaleString()],
  ].filter(([, value]) => value);
  return (
    <ApiModal icon={Info} title={t("rev.details")} subtitle={item.title} width="max-w-lg" onClose={onClose}>
      <dl className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4 text-[12.5px]">
        {rows.map(([label, value]) => (
          <div key={label} className="flex gap-3">
            <dt className="w-28 shrink-0 text-[var(--cf-text-muted)]">{label}</dt>
            <dd className="min-w-0 whitespace-pre-wrap break-words text-[var(--cf-text)]">{value}</dd>
          </div>
        ))}
      </dl>
    </ApiModal>
  );
}
