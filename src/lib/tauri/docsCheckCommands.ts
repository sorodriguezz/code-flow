import { invoke } from "./invoke";

/** «Documentación» — mirrors `commands::docs_check_cmd`. */

export interface DocsRun {
  findings: number;
  documents: number;
  /** Notes and architecture documents of the workspace that were read. */
  outside: number;
  citations: number;
  /** Web addresses «Comprobar también enlaces externos» would ask. */
  webLinks: number;
  millis: number;
}

/** Mirrors `docs_check::external::Report`. */
export interface DocsExternalReport {
  checked: number;
  dead: number;
  /** Asked, and what came back proves nothing: a timeout, a login wall, a server error. */
  unsure: number;
  /** Not asked: not on the public web, cited by a local-only note, or beyond the cap. */
  skipped: number;
}

/** Mirrors `docs_check::NoteMark`. */
export interface NoteCitationMark {
  line: number;
  cited: string;
  title: string;
  detail: string;
  fix: string;
  repository: string;
}

/** Checks the repository's documents and keeps the «Documentación» run. Nothing is fetched. */
export const docsCheckRun = (projectId: string) => invoke<DocsRun>("docs_check_run", { projectId });
/** Asks the web addresses the documents cite whether they answer — only when a person asks. */
export const docsCheckExternal = (projectId: string) => invoke<DocsExternalReport>("docs_check_external", { projectId });
/** Writes `to` where line `line` of the repository's document `path` cites `from`, and checks again. */
export const docsCheckApplyFix = (projectId: string, path: string, line: number, from: string, to: string) =>
  invoke<DocsRun>("docs_check_apply_fix", { projectId, path, line, from, to });
/** What a note cites, of its workspace's repositories, that is gone. */
export const notesCheckCitations = (noteId: string) => invoke<NoteCitationMark[]>("notes_check_citations", { noteId });
