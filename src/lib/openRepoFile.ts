import { focusEditorOn, openInMainWindow } from "./editorIslands";
import { WINDOW } from "./windowIdentity";
import { useUiStore } from "../state/uiStore";
import { useWorkspaceStore } from "../state/workspaceStore";

/**
 * Opening a file an answer names — `src/app.ts:42` in its text, a chip under it — in the editor.
 *
 * A chat names files three ways: absolutely (what a tool was given), relative to its repository
 * (how a repository chat's answers write them), and, in a workspace chat, with the repository's
 * folder in front (`api/src/app.ts`). The editor opens a path relative to one project, so the
 * first step is finding which project a name belongs to — and saying "none" for a path outside
 * every repository of the app, which is not the editor's to open.
 */

export interface RepoFile {
  projectId: string;
  /** Relative to the project's folder, with `/` separators — what the editor opens. */
  relPath: string;
}

interface ProjectDir {
  id: string;
  local_path: string;
}

const norm = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");
const isAbsolute = (path: string) => path.startsWith("/") || /^[A-Za-z]:\//.test(path);
const sameFs = (a: string, b: string) => (/^[A-Za-z]:\//.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b);

/**
 * The project a path belongs to and the path inside it, or `null`.
 *
 * - An absolute path belongs to the project whose folder contains it — the deepest one, so a
 *   repository nested in another's folder wins.
 * - A relative path belongs to `preferId` (the repository chat's repository) when there is one.
 * - Otherwise (a workspace chat) its first segment must be a project's folder name.
 *
 * A path that climbs out (`..`) is never resolved: it names something by where the answer was
 * standing, which this cannot know.
 */
export function locateRepoFile(path: string, projects: readonly ProjectDir[], preferId?: string | null): RepoFile | null {
  const want = norm(path.trim()).replace(/^\.\//, "");
  if (!want || want.split("/").includes("..")) return null;
  if (isAbsolute(want)) {
    let best: RepoFile | null = null;
    let depth = -1;
    for (const project of projects) {
      const root = norm(project.local_path);
      if (!root || want.length <= root.length + 1) continue;
      if (!sameFs(want.slice(0, root.length), root) || want[root.length] !== "/") continue;
      if (root.length > depth) {
        depth = root.length;
        best = { projectId: project.id, relPath: want.slice(root.length + 1) };
      }
    }
    return best;
  }
  if (want.startsWith("~")) return null;
  if (preferId && projects.some((project) => project.id === preferId)) return { projectId: preferId, relPath: want };
  const cut = want.indexOf("/");
  if (cut <= 0) return null;
  const first = want.slice(0, cut);
  const owner = projects.find((project) => norm(project.local_path).split("/").pop() === first);
  return owner ? { projectId: owner.id, relPath: want.slice(cut + 1) } : null;
}

/**
 * A workspace chat's reading of a path: the conversation spans repositories, so the repository in
 * front of a relative path (`web/src/app.ts`) — or an absolute path — decides, and only a path that
 * names none falls to `fallbackId` (the repository the editor has in front), then to the workspace's
 * one repository when it has just one. `projects` are the workspace's: a path of another
 * workspace's repository is not this chat's to write.
 */
export function locateWorkspaceFile(path: string, projects: readonly ProjectDir[], fallbackId?: string | null): RepoFile | null {
  const named = locateRepoFile(path, projects, null);
  if (named) return named;
  // Absolute and outside every repository of the workspace: nothing to fall back to.
  if (isAbsolute(norm(path.trim()))) return null;
  const fallback = fallbackId && projects.some((project) => project.id === fallbackId) ? fallbackId : projects.length === 1 ? projects[0].id : null;
  return fallback ? locateRepoFile(path, projects, fallback) : null;
}

function allProjects(): ProjectDir[] {
  return Object.values(useWorkspaceStore.getState().projectsByWorkspace).flat();
}

/** Whether `path` names a file of a repository the app has — what decides if a reference is a link. */
export function canOpenRepoFile(path: string, preferId?: string | null, spans?: readonly ProjectDir[]): boolean {
  return locate(path, preferId, spans) !== null;
}

/** `spans`: the repositories of a workspace chat, read with [`locateWorkspaceFile`]; without them
 *  a relative path is the chat's own repository's (`preferId`). */
function locate(path: string, preferId?: string | null, spans?: readonly ProjectDir[]): RepoFile | null {
  return spans ? locateWorkspaceFile(path, spans, preferId) : locateRepoFile(path, allProjects(), preferId);
}

/**
 * Opens `path` in the editor at `line`. From the main window the editor comes to the front on the
 * file's project; from a window of its own (a chat island) the main window is asked to, since that
 * is where the editor lives. `false` when the path belongs to no repository of the app.
 */
export function openRepoFile(path: string, line?: number, preferId?: string | null, spans?: readonly ProjectDir[]): boolean {
  const found = locate(path, preferId, spans);
  if (!found) return false;
  if (!WINDOW.main) {
    openInMainWindow(found.projectId, found.relPath, line);
    return true;
  }
  void focusEditorOn(found.projectId).then(() => useUiStore.getState().openInEditor(found.relPath, line));
  return true;
}
