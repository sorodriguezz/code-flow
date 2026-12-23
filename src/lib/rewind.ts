/** What a turn changed in one repository, as both chats know it (`TurnChangePart`). */
export interface RewindPart {
  repoPath: string;
  repo?: string;
  checkpointId: string;
  paths: readonly string[];
}

export interface RewindFile {
  repoPath: string;
  repo?: string;
  path: string;
  /** The restore point that holds the file as it was before the first undone turn that touched it. */
  checkpointId: string;
}

/**
 * The files «Volver a este punto» puts back, given what each undone turn changed, **oldest turn
 * first**: every file any of them touched, each from the oldest restore point among them. A later
 * one already holds an earlier turn's edits, and would bring back half of what is being undone.
 */
export function rewindFiles(turns: readonly (readonly RewindPart[] | undefined)[]): RewindFile[] {
  const out = new Map<string, RewindFile>();
  for (const parts of turns)
    for (const part of parts ?? [])
      for (const path of part.paths) {
        const repoPath = part.repoPath.replace(/[\\/]+$/, "");
        const key = `${repoPath}\n${path}`;
        if (!out.has(key)) out.set(key, { repoPath, repo: part.repo, path, checkpointId: part.checkpointId });
      }
  return [...out.values()].sort((a, b) => a.repoPath.localeCompare(b.repoPath) || a.path.localeCompare(b.path));
}

/** The files grouped as `restoreAiTurn` takes them: one entry per repository and restore point. */
export function restoreParts(files: readonly RewindFile[]): { repoPath: string; checkpointId: string; paths: string[] }[] {
  const out = new Map<string, { repoPath: string; checkpointId: string; paths: string[] }>();
  for (const file of files) {
    const key = `${file.repoPath}\n${file.checkpointId}`;
    const part = out.get(key) ?? { repoPath: file.repoPath, checkpointId: file.checkpointId, paths: [] };
    part.paths.push(file.path);
    out.set(key, part);
  }
  return [...out.values()];
}
