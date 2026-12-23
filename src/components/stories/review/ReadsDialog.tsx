import { FolderGit2 } from "lucide-react";
import { TaskModelTag } from "../../ai/ModelTag";
import { ApiModal, PrimaryButton } from "../../api/ApiModal";
import { Checkbox } from "../../common/Checkbox";
import { useT } from "../../../state/languageStore";
import { useWorkItemReviewStore } from "../../../state/workItemReviewStore";
import { useActiveProjects } from "../../../state/workspaceStore";
import { review } from "./parts";

const ROW = "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[12.5px] text-[var(--cf-text)] hover:bg-[var(--cf-hover)]";

/** What the AI reads before it proposes anything, and which model does. */
export function ReadsDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const repos = useActiveProjects();
  const picked = useWorkItemReviewStore((s) => s.projectIds);
  const notes = useWorkItemReviewStore((s) => s.useContext);
  return (
    <ApiModal
      icon={FolderGit2}
      title={t("rev.readsTitle")}
      width="max-w-md"
      onClose={onClose}
      footer={
        <span className="ml-auto">
          <PrimaryButton onClick={onClose}>{t("huReview.doneEditing")}</PrimaryButton>
        </span>
      }
    >
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <section>
          <h3 className="px-2 text-[12px] font-medium text-[var(--cf-text-muted)]">{t("rev.repos")}</h3>
          <div className="mt-1 max-h-60 overflow-y-auto">
            {repos.length === 0 && <p className="px-2 py-1.5 text-[12.5px] text-[var(--cf-text-muted)]">{t("huReview.noRepos")}</p>}
            {repos.map((repo) => (
              <label key={repo.id} className={ROW}>
                <Checkbox checked={picked.includes(repo.id)} onChange={() => review().toggleProject(repo.id)} />
                <span className="min-w-0 truncate">{repo.name}</span>
              </label>
            ))}
          </div>
          <p className="mt-1 px-2 text-[12px] leading-snug text-[var(--cf-text-muted)]">{t("rev.readsNote")}</p>
        </section>
        <label className={ROW} title={t("huReview.useContextHint")}>
          <Checkbox checked={notes} onChange={(on) => review().setUseContext(on)} />
          {t("rev.useNotes")}
        </label>
        <div className="flex items-center gap-2 px-2 text-[12.5px] text-[var(--cf-text)]">
          {t("rev.model")}
          <TaskModelTag task="work_item_review" title={t("huReview.modelTagHint")} />
        </div>
      </div>
    </ApiModal>
  );
}
