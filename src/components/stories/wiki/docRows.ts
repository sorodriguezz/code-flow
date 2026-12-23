import { useMemo } from "react";
import { useDocsStore } from "../../../state/docsStore";
import { useT } from "../../../state/languageStore";
import { useUiStore } from "../../../state/uiStore";
import type { SpecRow } from "../shared/specRow";

function openDoc(id: string): void {
  useUiStore.getState().setStoriesMode("wiki");
  void useDocsStore.getState().select(id);
}

/** The documents of the workspace as lines of the list, newest first. */
export function useDocRows(): SpecRow[] {
  const t = useT();
  const pages = useDocsStore((s) => s.pages);
  const runs = useDocsStore((s) => s.runByDoc);
  return useMemo(
    () =>
      pages.map((page): SpecRow => {
        const row = { kind: "doc" as const, id: page.id, title: page.title, when: page.updated_at };
        const open = () => openDoc(page.id);
        if (runs[page.id] || page.status === "generating") return { ...row, state: t("wiki.stateWriting"), tone: "running" };
        if (page.status === "error") {
          return { ...row, state: t("wiki.stateFailed"), tone: "error", todo: { label: t("wiki.todoFailed"), open } };
        }
        if (page.wiki_state === "behind") {
          return { ...row, state: t("wiki.stateBehind"), tone: "due", todo: { label: t("wiki.todoBehind"), open } };
        }
        return { ...row, state: t(page.wiki_state === "current" ? "wiki.stateCurrent" : "wiki.stateNever") };
      }),
    [pages, runs, t],
  );
}
