import { useEffect, useId, useRef, useState } from "react";
import { isAbsolute } from "@tauri-apps/api/path";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useFocusTrap } from "../../lib/useFocusTrap";
import { FolderOpen, GitBranchPlus, Loader2, X } from "lucide-react";
import { defaultCloneDir, findDuplicateProjects, gitClone } from "../../lib/tauri/commands";
import type { DuplicateProject } from "../../lib/tauri/commands";
import { onGitProgress } from "../../lib/tauri/events";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { pushErrorToast } from "../../state/toastStore";
import { notify } from "../../state/notificationStore";
import { windowVisible } from "../../lib/notifyGaps";
import { useT } from "../../state/languageStore";
import { describeGitError } from "../../lib/gitErrors";
import { currentPlatform } from "../../lib/platform";
import type { Project } from "../../types/domain";
import { DEFAULT_WORKSPACE_COLOR } from "../../lib/workspaceColors";
import { buttonClass, iconButtonClass } from "../common/Button";
import { fieldClass } from "../common/recipes";

function deriveName(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  const last = trimmed.split(/[\\/]/).pop() ?? "repo";
  return last.replace(/\.git$/i, "") || "repo";
}

export function CloneRepoModal({
  workspaceId,
  initialUrl,
  onClose,
  onCloned,
}: {
  workspaceId: string;
  /** Prefills the URL field — used when the clone was offered for a specific repository (the
   * "this pull request's repo isn't in CodeFlow yet" path). */
  initialUrl?: string;
  onClose: () => void;
  /** Fires with the freshly-added project, before `onClose`, so the caller can continue whatever
   * it needed the repository for. */
  onCloned?: (project: Project) => void;
}) {
  const addProject = useWorkspaceStore((s) => s.addProject);
  const t = useT();
  /** The clone root and the separator to append a name with, both from Rust. The separator is not
   *  cosmetic: this used to build the destination as `${baseDir}/${name}`, a forward slash onto a
   *  root that on Windows is `C:\\CodeFlow\\repos`, and the mixed path it produced went on to live
   *  in `projects.local_path` for the life of the project. */
  const [base, setBase] = useState({ root: "", separator: currentPlatform() === "windows" ? "\\" : "/" });
  const [folder, setFolder] = useState<string | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [url, setUrl] = useState(initialUrl ?? "");
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [cloning, setCloning] = useState(false);
  // A large repository clones for minutes; whether this modal is still there to show the end.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [lines, setLines] = useState<string[]>([]);
  /** The repository this workspace already holds, when the URL turns out to name it. Kept in the
   *  modal rather than pushed as a toast: the answer is about the URL still in the field, and it
   *  has to stay readable while the user edits it or goes to switch workspace. */
  const [duplicate, setDuplicate] = useState<DuplicateProject | null>(null);

  useEffect(() => {
    void defaultCloneDir().then(setBase).catch((e) => pushErrorToast(String(e)));
  }, []);

  useEffect(() => {
    if (!nameEdited && url.trim()) setName(deriveName(url));
  }, [url, nameEdited]);

  // A refusal belongs to the URL and destination that were checked.
  useEffect(() => setDuplicate(null), [url, folder, name]);

  // Falls back to the repo's own name whenever the field is left blank — whether the
  // user never touched it, or cleared it out on purpose — rather than blocking Clone.
  const effectiveName = name.trim() || deriveName(url);
  const windows = base.separator === "\\";
  const folderInput = folder ?? base.root;
  const parent = !folderInput.trim() ? "" : windows ? folderInput.replace(/\//g, "\\") : folderInput;
  const endsInSeparator = parent.endsWith(base.separator);
  const invalidName = effectiveName === "." || effectiveName === ".." || effectiveName.includes("/") ||
    (windows && /[\\:]/.test(effectiveName));
  const dest = parent && !invalidName ? `${parent}${endsInSeparator ? "" : base.separator}${effectiveName}` : "";

  const changeFolder = (path: string) => {
    setFolder(path);
    setFolderError(null);
  };

  const browse = async () => {
    try {
      const picked = await openDialog({ directory: true, multiple: false, defaultPath: parent || undefined, title: t("clone.destination") });
      if (typeof picked === "string") changeFolder(picked);
    } catch (e) {
      pushErrorToast(String(e));
    }
  };

  const clone = async () => {
    if (!url.trim() || !dest) return;
    setCloning(true);
    setLines([]);
    setDuplicate(null);
    // Asked before a byte is fetched. A workspace holds a repository once, and the copy it already
    // holds is usually somewhere else entirely — which is the whole reason a path comparison never
    // caught this. Finding out afterwards would mean a finished download in a folder nobody wanted
    // and a project that can't be registered anyway.
    try {
      if (!(await isAbsolute(parent))) {
        setFolderError(t("clone.absoluteFolder"));
        setCloning(false);
        return;
      }
      const [existing] = await findDuplicateProjects(workspaceId, [
        { path: dest, remote_url: url.trim() },
      ]);
      if (existing) {
        setDuplicate(existing);
        setCloning(false);
        return;
      }
    } catch (e) {
      pushErrorToast(String(e));
      setCloning(false);
      return;
    }
    let unlistenProgress: (() => void) | undefined;
    try {
      unlistenProgress = await onGitProgress((e) => {
        if (e.op === "clone") setLines((prev) => [...prev.slice(-200), e.line]);
      });
      await gitClone(url.trim(), dest);
      const project = await addProject({
        workspace_id: workspaceId,
        name: effectiveName,
        local_path: dest,
        remote_url: url.trim(),
        color: DEFAULT_WORKSPACE_COLOR,
        icon: "git-branch",
        ado_org: null,
        ado_project: null,
        ado_repo_id: null,
        github_owner: null,
        github_repo: null,
        github_host: null,
        gitlab_project: null,
        gitlab_host: null,
      });
      notify({
        source: "git",
        workspaceId,
        titleKey: "notifications.gaps.cloneDone",
        detail: effectiveName,
        status: "success",
        target: { view: "graph", projectId: project.id },
        key: `clone:${dest}`,
        seenHere: mounted.current && windowVisible(),
      });
      onCloned?.(project);
      onClose();
    } catch (e) {
      // "No such repository", "the remote refused your credentials", "no network" — the clone's
      // failures are the remote ones, and `describeGitError` turns each into what to do about it.
      const why = describeGitError(e, t);
      const here = mounted.current && windowVisible();
      if (here) pushErrorToast(why);
      notify({
        source: "git",
        workspaceId,
        titleKey: "notifications.gaps.cloneFailed",
        detail: `${effectiveName || url.trim()} — ${why}`,
        status: "error",
        key: `clone:${dest}`,
        seenHere: here,
      });
    } finally {
      setCloning(false);
      unlistenProgress?.();
    }
  };

  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const urlId = useId();
  const nameId = useId();
  const folderId = useId();
  useFocusTrap(panelRef, true);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onClick={(e) => e.stopPropagation()}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-[460px] rounded-[14px] border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-5 shadow-[var(--cf-shadow-modal)]"
      >
        <div className="mb-3 flex items-center justify-between">
          <h3 id={titleId} className="flex items-center gap-1.5 text-[15px] font-semibold">
            <GitBranchPlus size={14} />
            {t("clone.title")}
          </h3>
          {!cloning && (
            <button onClick={onClose} aria-label={t("common.close")} className="text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]">
              <X size={15} />
            </button>
          )}
        </div>

        <label htmlFor={urlId} className="mb-1 block text-[12px] font-medium text-[var(--cf-text-muted)]">{t("clone.url")}</label>
        <input
          id={urlId}
          autoFocus
          disabled={cloning}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://github.com/user/repo.git"
          className={fieldClass({ className: "mb-3 w-full overflow-x-auto font-mono" })}
        />

        <label htmlFor={nameId} className="mb-1 block text-[12px] font-medium text-[var(--cf-text-muted)]">{t("clone.folderName")}</label>
        <input
          id={nameId}
          aria-invalid={invalidName}
          disabled={cloning}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setNameEdited(true);
          }}
          placeholder={deriveName(url) || "repo"}
          className={fieldClass({ className: "mb-1 w-full" })}
        />
        {invalidName && <p role="alert" className="text-[11px] text-[var(--cf-danger)]">{t("clone.invalidFolderName")}</p>}

        <label htmlFor={folderId} className="mb-1 mt-2 block text-[12px] font-medium text-[var(--cf-text-muted)]">{t("clone.destination")}</label>
        <div className="mb-1 flex items-center gap-1.5">
          <input
            id={folderId}
            required
            disabled={cloning}
            value={folderInput}
            onChange={(e) => changeFolder(e.target.value)}
            aria-invalid={!!folderError}
            aria-describedby={`${folderId}-hint`}
            spellCheck={false}
            className={fieldClass({ className: "min-w-0 flex-1 font-mono" })}
          />
          <button type="button" disabled={cloning} onClick={() => void browse()} aria-label={t("scaffold.browse")} title={t("scaffold.browse")} className={iconButtonClass()}>
            <FolderOpen size={14} />
          </button>
        </div>
        {folderError && <p role="alert" className="mb-1 text-[11px] text-[var(--cf-danger)]">{folderError}</p>}
        <p id={`${folderId}-hint`} className="mb-3 truncate font-mono text-[11px] text-[var(--cf-text-muted)]" title={dest}>
          {dest ? t("clone.finalPath", { path: dest }) : "…"}
        </p>

        {duplicate && (
          <p className="mb-3 rounded-md border border-[var(--cf-warning)]/40 bg-[var(--cf-warning)]/[0.08] px-2 py-1.5 text-[11px] text-[var(--cf-warning)]">
            {t("import.duplicateRepo", { name: duplicate.name, path: duplicate.local_path })}
          </p>
        )}

        {lines.length > 0 && (
          <div className="mb-3 max-h-32 overflow-auto rounded-md bg-[var(--cf-hover)] p-2 font-mono text-[11px] text-[var(--cf-text-muted)]">
            {lines.map((line, i) => (
              <div key={i} className="whitespace-pre-wrap break-all">
                {line}
              </div>
            ))}
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button
            disabled={cloning}
            onClick={onClose}
            className={buttonClass({ variant: "ghost" })}
          >
            {t("common.cancel")}
          </button>
          <button
            disabled={cloning || !url.trim() || !dest || !!folderError}
            onClick={clone}
            className={buttonClass({ variant: "primary" })}
          >
            {cloning ? <Loader2 size={13} className="animate-spin" /> : <GitBranchPlus size={13} />}
            {cloning ? t("clone.cloning") : t("clone.clone")}
          </button>
        </div>
      </div>
    </div>
  );
}
