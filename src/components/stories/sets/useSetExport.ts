import { Copy, FileText, FolderGit2, Sheet } from "lucide-react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import type { MenuItem } from "../../common/ContextMenu";
import { featureFileName, toFeatureFile } from "../../../lib/gherkin";
import { flushEdits } from "../../../lib/pendingEdits";
import { writeFileBytes } from "../../../lib/tauri/commands";
import { confirmAction } from "../../../state/confirmStore";
import { useT } from "../../../state/languageStore";
import { parseVerifyProjectIds, useStoriesStore } from "../../../state/storiesStore";
import { pushErrorToast, useToastStore } from "../../../state/toastStore";
import { useActiveProjects } from "../../../state/workspaceStore";
import { storiesCsv, storiesMarkdown } from "../storyExport";

/** Everything a set can be taken out as. Each one writes what is typed first, so the file never
 * lags the screen. */
export function useSetExport(batchId: string) {
  const t = useT();
  const repos = useActiveProjects();
  const batch = useStoriesStore((s) => s.batches.find((b) => b.id === batchId));
  const now = async () => {
    await flushEdits();
    const state = useStoriesStore.getState();
    const current = state.batches.find((b) => b.id === batchId);
    return current ? { batch: current, stories: state.storiesFor(batchId) } : null;
  };
  const say = (text: string) => useToastStore.getState().pushToast(text, "success");
  const attempt = (work: () => Promise<void>) => void work().catch((e: unknown) => pushErrorToast(String(e)));

  const copyFeature = () =>
    attempt(async () => {
      const set = await now();
      if (!set) return;
      await navigator.clipboard.writeText(toFeatureFile(set.batch, set.stories));
      say(t("qa.featureCopied"));
    });

  const saveFeature = () =>
    attempt(async () => {
      const set = await now();
      // Asked every time: this writes into the person's source tree, over the previous export.
      if (!set || !(await confirmAction(t("qa.saveFeatureConfirm", { name: featureFileName(set.batch) })))) return;
      const path = await useStoriesStore.getState().exportFeature(batchId);
      if (path) say(t("qa.featureSaved", { path }));
    });

  const saveAs = (format: "md" | "csv") =>
    attempt(async () => {
      const set = await now();
      if (!set) return;
      const stem = (set.batch.title.trim() || "historias").replace(/[\\/:*?"<>|]+/g, "-");
      const path = await saveDialog({ defaultPath: `${stem}.${format}`, filters: [{ name: format.toUpperCase(), extensions: [format] }] }).catch(() => null);
      if (!path) return;
      const text =
        format === "md"
          ? storiesMarkdown(set.batch, set.stories, { criteria: t("stories.criteriaHeading"), points: t("stories.pointsLabel"), tags: t("stories.tagsLabel") })
          : storiesCsv(set.stories);
      await writeFileBytes(path, new TextEncoder().encode(text));
      say(t("stories.exported"));
    });

  const verify = batch ? parseVerifyProjectIds(batch.verify_project_ids) : [];
  const into = repos.find((repo) => repo.id === (batch?.feature_project_id ?? verify[0]))?.name;
  const items: MenuItem[] = [
    { label: t("stories.copyFeature"), icon: Copy, onClick: copyFeature },
    {
      label: into ? t("stories.saveFeatureIn", { repo: into }) : t("stories.saveFeatureNoRepo"),
      icon: FolderGit2,
      disabled: !into,
      onClick: saveFeature,
    },
    { label: t("stories.exportMarkdown"), icon: FileText, separated: true, onClick: () => saveAs("md") },
    { label: t("stories.exportCsv"), icon: Sheet, onClick: () => saveAs("csv") },
  ];
  return { items, copyFeature };
}
