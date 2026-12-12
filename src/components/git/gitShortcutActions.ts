/**
 * What the ⌃⇧G letters do when no screen on show has a better answer.
 *
 * The git letters are global (⌃⇧G then A stages everything wherever you are), so each needs a way
 * to act that does not depend on Cambios or the graph being mounted. The screens still register
 * handlers where they do it better — Cambios spins its own button for «agregar todo», the graph
 * branches from the commit you have open — and these are what runs when none of them is on screen.
 *
 * Store actions and dialogs only: this file is imported by the shortcut catalog, so it must not pull
 * a component in.
 */
import { useRepoStore } from "../../state/repoStore";
import { useUiStore } from "../../state/uiStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { promptAction } from "../../state/promptStore";
import { pushErrorToast, pushSuccessToast, useToastStore } from "../../state/toastStore";
import { translate, useLanguageStore } from "../../state/languageStore";
import { openRepoInBrowser } from "../../lib/tauri/commands";
import { useCreatePrRequest } from "./createPrRequest";
import type { Project } from "../../types/domain";

/** A one-off line in the language the app is in — for the few messages only the keyboard can
 *  provoke, which the translation files have no reason to carry. */
function say(es: string, en: string): void {
  useToastStore.getState().pushToast(useLanguageStore.getState().language === "es" ? es : en, "info");
}

function hasRepo(): boolean {
  return !!useRepoStore.getState().repoPath;
}

export function stageAllNow(): boolean {
  if (!hasRepo()) return false;
  const status = useRepoStore.getState().status;
  if (!status || status.unstaged.length + status.untracked.length === 0) {
    say("No hay cambios para agregar.", "Nothing to stage.");
    return true;
  }
  void useRepoStore.getState().stageAll();
  return true;
}

export function unstageAllNow(): boolean {
  if (!hasRepo()) return false;
  const status = useRepoStore.getState().status;
  if (!status || status.staged.length === 0) {
    say("No hay cambios en stage.", "Nothing is staged.");
    return true;
  }
  void useRepoStore.getState().unstageAll();
  return true;
}

/** «Guardar en stash» with a message to name it, untracked files included — the sidebar's own. */
export function stashNow(): boolean {
  if (!hasRepo()) return false;
  const status = useRepoStore.getState().status;
  if (!status || status.staged.length + status.unstaged.length + status.untracked.length === 0) {
    say("No hay cambios para guardar en stash.", "No changes to stash.");
    return true;
  }
  void (async () => {
    const message = await promptAction(translate("sidebar.stashCurrentChanges"), {
      placeholder: translate("sidebar.stashMessage"),
      allowEmpty: true,
    });
    if (message === null) return;
    await useRepoStore.getState().stashSave(message || undefined, true);
  })();
  return true;
}

/** Pops the newest stash. `stashPop` asks first, as it does from the sidebar. */
export function stashPopNow(): boolean {
  if (!hasRepo()) return false;
  const newest = useRepoStore.getState().stashes[0];
  if (!newest) {
    say("No hay nada en el stash.", "The stash is empty.");
    return true;
  }
  void useRepoStore.getState().stashPop(newest.index);
  return true;
}

/**
 * A new branch, from the commit open in the graph when the graph is on screen and one is, and from
 * HEAD otherwise. Not checked out — the graph's «Crear rama aquí» does not either.
 */
export function newBranchNow(): boolean {
  if (!hasRepo()) return false;
  const repo = useRepoStore.getState();
  const onGraph = useUiStore.getState().activeView === "graph";
  const from = onGraph && repo.selectedCommitId ? repo.commits.find((c) => c.id === repo.selectedCommitId) : undefined;
  void (async () => {
    const name = await promptAction(translate(from ? "graph.branchHerePrompt" : "sidebar.newBranchName"), {
      placeholder: translate("graph.branchHerePlaceholder"),
      confirmLabel: translate("sidebar.newBranch"),
      validate: (value) => (value.trim() ? null : translate("graph.branchHereEmpty")),
    });
    if (!name) return;
    const trimmed = name.trim();
    await useRepoStore.getState().createBranch(trimmed, from?.id);
    if (useRepoStore.getState().branches.some((b) => !b.is_remote && b.name === trimmed)) {
      pushSuccessToast(translate("graph.branchHereDone", { name: trimmed }));
    }
  })();
  return true;
}

/** Whether a project is linked to a host a pull request can be opened on — the sidebar's test. */
function linkedToHost(project: Project): boolean {
  return Boolean(
    (project.ado_org && project.ado_project && project.ado_repo_id) ||
      (project.github_owner && project.github_repo) ||
      project.gitlab_project ||
      (project.bitbucket_workspace && project.bitbucket_repo),
  );
}

export function createPrNow(): boolean {
  const project = useWorkspaceStore.getState().activeProject();
  if (!project) return false;
  if (!linkedToHost(project)) {
    say(
      "Este repositorio no está vinculado a un host (GitHub, GitLab, Azure DevOps o Bitbucket).",
      "This repository is not linked to a host (GitHub, GitLab, Azure DevOps or Bitbucket).",
    );
    return true;
  }
  useCreatePrRequest.getState().open(project);
  return true;
}

/** The repository's home page on its host, from its actual remote — the sidebar's 🌐. */
export function openRepoOnWebNow(): boolean {
  const project = useWorkspaceStore.getState().activeProject();
  if (!project) return false;
  void openRepoInBrowser(project.id).catch((e: unknown) => pushErrorToast(String(e)));
  return true;
}
