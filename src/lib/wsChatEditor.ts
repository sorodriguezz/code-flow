import { collectEditorContext, type EditorContextPayload } from "./editorContext";

/**
 * The editor's state for a workspace chat's turn: which repository the Editor shows and what is
 * open in it — the open file, the selection, unsaved buffers, the markers.
 *
 * Only while the Editor is what is on screen, and only for a repository this turn may reach: the
 * chat is about the whole workspace, so a file left open in a view nobody is looking at, or in a
 * repository the user left out of the turn, is not what the question is about. The backend checks
 * the repository again and says each part once per session (`workspace_chat_code`).
 */
export interface WorkspaceEditorState {
  projectId: string;
  context: EditorContextPayload;
}

export function workspaceEditorState(
  at: {
    /** The view on screen (`uiStore.activeView`). */
    view: string;
    /** The repository the Editor shows. */
    projectId: string | null;
    /** The chat's workspace's repositories. */
    workspaceProjects: readonly string[];
    /** The repositories this turn was narrowed to; `null` is all of them. */
    scope: readonly string[] | null;
  },
  message: string,
): WorkspaceEditorState | null {
  if (at.view !== "editor" || !at.projectId) return null;
  if (!at.workspaceProjects.includes(at.projectId)) return null;
  if (at.scope && at.scope.length > 0 && !at.scope.includes(at.projectId)) return null;
  const context = collectEditorContext(at.projectId, message);
  return context ? { projectId: at.projectId, context } : null;
}
