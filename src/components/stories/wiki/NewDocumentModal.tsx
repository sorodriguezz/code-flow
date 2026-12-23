import { useState } from "react";
import { BookText } from "lucide-react";
import { ApiModal, GhostButton, PrimaryButton } from "../../api/ApiModal";
import { Select } from "../../common/Select";
import { useDocsStore } from "../../../state/docsStore";
import { useT } from "../../../state/languageStore";
import { useActiveProjects, useWorkspaceStore } from "../../../state/workspaceStore";
import type { DocScope } from "../../../types/domain";
import { FIELD, SCOPE_ICON } from "./wikiParts";

/**
 * Starting a document is choosing what it is *about*, and the two answers are different questions.
 *
 * A repository document is bound to one checkout at creation and stays bound: regenerating it later
 * must describe the same thing, not whatever happens to be ticked in a picker. A workspace document
 * has no single subject — it is about what happens between the repositories — so it takes its
 * repository set at generation time instead.
 *
 * A dialog rather than a panel that unfolds inside the sidebar: the choice needs both descriptions
 * side by side to be a choice at all, and at the width of the rail they stack into a column of
 * eight lines that pushes the document list off the screen.
 */
export function NewDocumentModal({ onClose, onCreated }: { onClose: () => void; onCreated?: (id: string) => void }) {
  const t = useT();
  const repos = useActiveProjects();
  const activeProjectId = useWorkspaceStore((s) => s.activeProjectId);
  const [scope, setScope] = useState<DocScope>(repos.length > 0 ? "repo" : "workspace");
  const [projectId, setProjectId] = useState(repos.some((r) => r.id === activeProjectId) ? activeProjectId! : (repos[0]?.id ?? ""))
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState("");

  const repo = repos.find((r) => r.id === projectId);
  const suggested = scope === "repo" ? (repo?.name ?? "") : t("docs.workspaceDocTitle");

  const create = async () => {
    const finalTitle = title.trim() || suggested;
    if (!finalTitle || busy || (scope === "repo" && !projectId)) return;
    setBusy(true);
    const id = await useDocsStore.getState().create(scope, finalTitle, scope === "repo" ? projectId : undefined);
    setBusy(false);
    if (!id) return;
    onCreated?.(id);
    onClose();
  };

  return (
    <ApiModal
      icon={BookText}
      title={t("docs.new")}
      subtitle={t("docs.newSubtitle")}
      width="max-w-lg"
      dismissOnBackdrop={false}
      onClose={onClose}
      footer={
        <span className="ml-auto flex items-center gap-2">
          <GhostButton onClick={onClose}>{t("common.cancel")}</GhostButton>
          <PrimaryButton onClick={() => void create()} disabled={busy || (scope === "repo" && !projectId)}>
            {t("docs.create")}
          </PrimaryButton>
        </span>
      }
    >
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
        <div className="grid grid-cols-1 gap-2 fit-sm:grid-cols-2">
          {(["repo", "workspace"] as const).map((option) => {
            const Icon = SCOPE_ICON[option];
            const on = scope === option;
            return (
              <button
                key={option}
                type="button"
                onClick={() => setScope(option)}
                aria-pressed={on}
                className={`flex flex-col items-start gap-1 rounded-md border px-2.5 py-2 text-left transition-colors ${
                  on
                    ? "border-[color-mix(in_oklab,var(--cf-accent)_45%,transparent)] bg-[var(--cf-accent-soft)]"
                    : "border-[var(--cf-border)] hover:border-[var(--cf-accent)]"
                }`}
              >
                <span
                  className={`flex items-center gap-1.5 text-[13px] font-medium ${
                    on ? "text-[var(--cf-accent)]" : "text-[var(--cf-text)]"
                  }`}
                >
                  <Icon size={13} />
                  {t(option === "repo" ? "docs.scopeRepo" : "docs.scopeWorkspace")}
                </span>
                <span className="text-[11px] leading-snug text-[var(--cf-text-muted)]">
                  {t(option === "repo" ? "docs.scopeRepoHint" : "docs.scopeWorkspaceHint")}
                </span>
              </button>
            );
          })}
        </div>

        {scope === "repo" && (
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--cf-text-muted)]">{t("docs.whichRepo")}</span>
            <Select
              size="field"
              value={projectId}
              ariaLabel={t("docs.whichRepo")}
              placeholder={t("docs.whichRepo")}
              onChange={setProjectId}
              options={repos.map((r) => ({ value: r.id, label: r.name }))}
            />
          </label>
        )}

        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-[var(--cf-text-muted)]">{t("docs.titlePlaceholder")}</span>
          <input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) void create();
            }}
            placeholder={suggested || t("docs.titlePlaceholder")}
            aria-label={t("docs.titlePlaceholder")}
            className={FIELD}
          />
        </label>

        {scope === "repo" && (
          <p className="text-[11px] leading-snug text-[var(--cf-text-muted)]">{t("docs.repoSubjectHint")}</p>
        )}
      </div>
    </ApiModal>
  );
}
