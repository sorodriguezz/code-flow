import { useEffect, useState, type ReactNode } from "react";
import { Check, FileCode2, GitMerge, X } from "lucide-react";
import { useRepoStore } from "../../state/repoStore";
import { useConflictEditorStore } from "../../state/conflictEditorStore";
import { useConflictMarkerStore } from "../../state/conflictMarkerStore";
import { useT } from "../../state/languageStore";
import type { TranslationKey } from "../../lib/i18n/translations";
import type { OperationKind } from "../../types/domain";
import { acceptAllConflicts, modelKey } from "./conflictLens";

const TITLES: Record<OperationKind, TranslationKey> = {
  merge: "conflicts.titleMerge",
  revert: "conflicts.titleRevert",
  cherry_pick: "conflicts.titleCherryPick",
  rebase: "conflicts.titleRebase",
};

const sideButtonClass =
  "flex h-[26px] min-w-0 flex-1 items-center justify-center rounded-md border border-[var(--cf-border)] px-2 text-[11.5px] transition-colors hover:bg-[var(--cf-hover)] disabled:opacity-40";

/**
 * The editor's Conflicts panel: the files git left in conflict, each with what can be done to it
 * from here, and the operation's Continue/Abort at the foot.
 *
 * «Todo lo nuestro / lo de ellos» acts on the open buffer when the file is open — every block at
 * once, as undoable edits (`acceptAllConflicts`) — and on the file on disk through git otherwise.
 * «Marcar resuelto» waits until the buffer has no markers left, and saves it first.
 */
export function ConflictsPanel({
  projectId,
  onOpen,
  onBeforeResolve,
  headerAction,
}: {
  projectId: string;
  onOpen: (path: string) => void;
  /** Saves the file's buffer if it is open — `false` when that did not work, and nothing is marked. */
  onBeforeResolve: (path: string) => Promise<boolean>;
  headerAction?: ReactNode;
}) {
  const t = useT();
  const conflicts = useRepoStore((s) => s.conflicts);
  const operation = useRepoStore((s) => s.operation);
  const sequenced = useRepoStore((s) => s.operationSequenced);
  const preparedMessage = useRepoStore((s) => s.operationMessage);
  const busy = useRepoStore((s) => s.busy);
  const counts = useConflictMarkerStore((s) => s.counts);
  const [message, setMessage] = useState(preparedMessage ?? "");
  useEffect(() => {
    setMessage(preparedMessage ?? (operation === "merge" ? "Merge" : ""));
  }, [preparedMessage, operation]);

  const ownCommit = operation !== null && !sequenced;
  const isMerge = operation === "merge";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-1.5 border-b border-[var(--cf-border)] px-3 py-2">
        <span className="min-w-0 truncate text-[12px] font-semibold text-[var(--cf-text-muted)]">
          {t(operation ? TITLES[operation] : "editor.conflicts")}
          {conflicts.length > 0 && <span className="ml-1.5 font-normal text-[var(--cf-text-faint)]">{conflicts.length}</span>}
        </span>
        <div className="flex shrink-0 items-center gap-0.5">{headerAction}</div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
        {conflicts.length === 0 && (
          <p className="rounded-md px-2 py-4 text-center text-[12px] text-[var(--cf-text-faint)]">
            {operation ? t("conflicts.allResolvedContinue") : t("editor.conflictsNone")}
          </p>
        )}
        {conflicts.map((c) => {
          const uri = modelKey(projectId, c.path);
          const left = counts[uri];
          const open = left !== undefined;
          const name = c.path.split("/").pop() ?? c.path;
          const dir = c.path.slice(0, Math.max(0, c.path.length - name.length - 1));
          const side = (choice: "ours" | "theirs") => {
            if (open && left > 0) acceptAllConflicts(uri, choice);
            else void useRepoStore.getState().resolveConflict(c.path, choice);
          };
          return (
            <div key={c.path} className="flex flex-col gap-2 rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface)] p-2.5">
              <button type="button" onClick={() => onOpen(c.path)} className="flex min-w-0 items-center gap-2 text-left" title={c.path}>
                <FileCode2 size={13} className="shrink-0 text-[var(--cf-danger)]" />
                <span className="min-w-0 truncate text-[12.5px] font-semibold text-[var(--cf-text)]">{name}</span>
                {dir && <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--cf-text-faint)]">{dir}</span>}
              </button>
              <span className="text-[11.5px] text-[var(--cf-text-muted)]">
                {!open
                  ? t("editor.conflictsOnDisk")
                  : left === 0
                    ? t("editor.conflictsReady")
                    : left === 1
                      ? t("editor.conflictsOneInFile")
                      : t("editor.conflictsInFile", { n: left })}
              </span>
              <div className="flex gap-1.5">
                <button type="button" disabled={busy} onClick={() => side("ours")} className={`${sideButtonClass} text-[var(--cf-success)]`}>
                  <span className="truncate">{t("editor.conflictAllOurs")}</span>
                </button>
                <button type="button" disabled={busy} onClick={() => side("theirs")} className={`${sideButtonClass} text-[#60a5fa]`}>
                  <span className="truncate">{t("editor.conflictAllTheirs")}</span>
                </button>
              </div>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => useConflictEditorStore.getState().open(c.path)}
                  className={`${sideButtonClass} gap-1.5 text-[var(--cf-text)]`}
                  title={t("conflictEditor.open")}
                >
                  <GitMerge size={12} className="shrink-0" />
                  <span className="truncate">{t("editor.conflictCompare")}</span>
                </button>
                <button
                  type="button"
                  disabled={busy || (open && left > 0)}
                  title={open && left > 0 ? t("editor.conflictMarkersLeftHint") : t("conflicts.markResolved")}
                  onClick={async () => {
                    if (await onBeforeResolve(c.path)) await useRepoStore.getState().markConflictResolved(c.path);
                  }}
                  className={`${sideButtonClass} gap-1.5 text-[var(--cf-text)]`}
                >
                  <Check size={12} className="shrink-0" />
                  <span className="truncate">{t("conflicts.markResolved")}</span>
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {operation && (
        <div className="flex flex-col gap-2 border-t border-[var(--cf-border)] p-2.5">
          {ownCommit && (
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={2}
              spellCheck={false}
              aria-label={t("conflicts.continueHint")}
              className="resize-none rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-2.5 py-1 font-mono text-[12px] text-[var(--cf-text)] outline-none focus:border-[var(--cf-accent)]"
            />
          )}
          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={busy || conflicts.length > 0 || (ownCommit && !message.trim())}
              title={ownCommit ? t("conflicts.continueHint") : t("conflicts.rebaseContinueHint")}
              onClick={() => void useRepoStore.getState().continueOperation(ownCommit ? message.trim() : undefined)}
              className="flex h-[28px] min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md bg-[var(--cf-accent-fill)] px-2.5 text-[12px] font-medium text-[var(--cf-on-accent)] disabled:opacity-40"
            >
              <GitMerge size={12} className="shrink-0" />
              <span className="truncate">{isMerge ? t("conflicts.completeMerge") : t("conflicts.continue")}</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void useRepoStore.getState().abortOperation()}
              className="flex h-[28px] shrink-0 items-center gap-1 rounded-md px-2.5 text-[12px] text-[var(--cf-danger)] hover:bg-[var(--cf-hover)]"
            >
              <X size={12} />
              {isMerge ? t("conflicts.abortMerge") : t("conflicts.abort")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
