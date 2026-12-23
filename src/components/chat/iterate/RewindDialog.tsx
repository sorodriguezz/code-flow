import { useEffect, useMemo, useState } from "react";
import { AlertCircle, ChevronRight, History, Loader2 } from "lucide-react";
import { ApiModal } from "../../api/ApiModal";
import { buttonClass } from "../../common/Button";
import { Checkbox } from "../../common/Checkbox";
import { Segmented } from "../../common/Segmented";
import { HunkView } from "../../ai/TurnReview";
import { lineHunks } from "../../../lib/liveGutter";
import { rewindFiles, type RewindFile, type RewindPart } from "../../../lib/rewind";
import { aiCheckpointFile, restoreAiTurn, restoreChatFiles, type TurnFile } from "../../../lib/tauri/commands";
import { useT } from "../../../state/languageStore";
import { pushErrorToast, pushSuccessToast, useToastStore } from "../../../state/toastStore";

type Mode = "both" | "code" | "chat";
type Read = { file: TurnFile } | { gone: true } | { error: string };

const UNDO_MS = 30_000;
const CHECKPOINT_GONE = "CHECKPOINT_GONE:";
const CHECKPOINT_CONFLICT = "CHECKPOINT_CONFLICT:";
const keyOf = (file: RewindFile) => `${file.repoPath}\n${file.path}`;

/**
 * «Volver a este punto», on a question: the conversation as it was before it, the files as they were
 * before the turns after it, or both. Everything it will do is on screen first — each file with its
 * differences against the disk, since what the user wrote there since goes too — and nothing is
 * restored by halves: with one restore point gone, the code is not offered.
 */
export function RewindDialog({
  question,
  turns,
  laterTurns,
  saveCopy,
  rewind,
  onRewound,
  onRestored,
  onClose,
}: {
  question: string;
  /** What each undone turn changed, oldest first. */
  turns: readonly (readonly RewindPart[] | undefined)[];
  laterTurns: number;
  /** Keeps the whole conversation as another one. Absent before it is on disk. */
  saveCopy?: () => Promise<void>;
  rewind: () => Promise<boolean>;
  /** The conversation was cut: its question goes back to the box. */
  onRewound: () => void;
  /** Only the code went back: the conversation has to be told. */
  onRestored: (paths: string[]) => void;
  onClose: () => void;
}) {
  const t = useT();
  const files = useMemo(() => rewindFiles(turns), [turns]);
  const [mode, setMode] = useState<Mode>(files.length > 0 ? "both" : "chat");
  const [read, setRead] = useState<Record<string, Read>>({});
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState<string | null>(null);
  const [copy, setCopy] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [epoch, setEpoch] = useState(0);

  useEffect(() => {
    let live = true;
    setRead({});
    for (const file of files)
      void aiCheckpointFile(file.repoPath, file.checkpointId, file.path)
        .then((found): Read => ({ file: found }))
        .catch((e: unknown): Read => (String(e).startsWith(CHECKPOINT_GONE) ? { gone: true } : { error: String(e) }))
        .then((result) => live && setRead((was) => ({ ...was, [keyOf(file)]: result })));
    return () => {
      live = false;
    };
  }, [files, epoch]);

  const loading = files.some((file) => !read[keyOf(file)]);
  const gone = files.filter((file) => {
    const got = read[keyOf(file)];
    return got && "gone" in got;
  });
  // A file already as it was has nothing to put back.
  const listed = files.filter((file) => {
    const got = read[keyOf(file)];
    return !got || !("file" in got) || got.file.binary || got.file.before !== got.file.after;
  });
  const restorable = listed.flatMap((file) => {
    const got = read[keyOf(file)];
    return got && "file" in got && !off.has(keyOf(file)) ? [{ file, revision: got.file.revision }] : [];
  });
  const noCode = gone.length > 0 || (!loading && listed.length === 0);
  const effective: Mode = noCode ? "chat" : mode;
  const withCode = effective !== "chat";
  const withChat = effective !== "code";
  const canGo = !busy && (withCode ? !loading && (withChat || restorable.length > 0) : true);
  const multi = new Set(files.map((f) => f.repoPath)).size > 1;

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      if (withChat && copy && saveCopy) await saveCopy();
      const parts = new Map<string, { repoPath: string; checkpointId: string; files: { path: string; revision: string }[] }>();
      if (withCode)
        for (const { file, revision } of restorable) {
          const key = `${file.repoPath}\n${file.checkpointId}`;
          const part = parts.get(key) ?? { repoPath: file.repoPath, checkpointId: file.checkpointId, files: [] };
          part.files.push({ path: file.path, revision });
          parts.set(key, part);
        }
      const undo = parts.size > 0 ? await restoreChatFiles([...parts.values()]) : [];
      if (undo.length > 0)
        useToastStore.getState().pushToast(t("iterate.rewind.restored", { n: restorable.length }), "success", {
          lifetimeMs: UNDO_MS,
          action: {
            label: t("iterate.rewind.undo"),
            run: () =>
              void restoreAiTurn(undo).then(
                () => pushSuccessToast(t("iterate.rewind.undone")),
                (e: unknown) => pushErrorToast(String(e)),
              ),
          },
        });
      if (withChat) {
        // Refused (a turn started elsewhere): the store said why, and the files have their undo.
        if (await rewind()) onRewound();
      } else onRestored(restorable.map(({ file }) => (multi && file.repo ? `${file.repo}/${file.path}` : file.path)));
      onClose();
    } catch (e) {
      const text = String(e);
      if (text.startsWith(CHECKPOINT_CONFLICT)) {
        setError(t("iterate.rewind.conflict", { path: text.slice(CHECKPOINT_CONFLICT.length) }));
        setEpoch((n) => n + 1);
      } else if (text.startsWith(CHECKPOINT_GONE)) {
        setError(t("iterate.rewind.gone"));
        setEpoch((n) => n + 1);
      } else setError(text);
      setBusy(false);
    }
  };

  return (
    <ApiModal
      icon={History}
      title={t("iterate.rewind.title")}
      width="max-w-2xl"
      busy={busy}
      onClose={onClose}
      footer={
        <div className="flex w-full justify-end gap-2">
          <button type="button" disabled={busy} onClick={onClose} className={buttonClass({ variant: "ghost" })}>
            {t("common.cancel")}
          </button>
          <button type="button" disabled={!canGo} onClick={() => void go()} className={buttonClass({ variant: "danger" })}>
            {busy && <Loader2 size={12} className="animate-spin" />}
            {t("iterate.rewind.go")}
          </button>
        </div>
      }
    >
      <div className="space-y-3 p-4 text-[13px] text-[var(--cf-text)]">
        <p className="line-clamp-3 rounded-lg bg-[var(--cf-hover)] px-2.5 py-1.5 text-[12.5px] [overflow-wrap:anywhere]">{question}</p>
        <Segmented<Mode>
          layoutId="cf-rewind-mode"
          ariaLabel={t("iterate.rewind.what")}
          full
          value={effective}
          onChange={setMode}
          options={[
            { value: "both", label: t("iterate.rewind.both"), disabled: noCode },
            { value: "chat", label: t("iterate.rewind.chat") },
            { value: "code", label: t("iterate.rewind.code"), disabled: noCode },
          ]}
        />
        {gone.length > 0 && (
          <p role="alert" className="flex items-start gap-2 text-[12px] leading-snug text-[var(--cf-warning)]">
            <AlertCircle size={13} className="mt-0.5 shrink-0" />
            {t("iterate.rewind.gone")}
          </p>
        )}
        {gone.length === 0 && noCode && <p className="text-[12px] text-[var(--cf-text-muted)]">{t("iterate.rewind.noFiles")}</p>}
        {withChat && (
          <div className="space-y-1.5">
            <p className="text-[12.5px] leading-snug">{t(laterTurns === 0 ? "iterate.rewind.cutsOne" : "iterate.rewind.cuts", { n: laterTurns + 1 })}</p>
            {saveCopy && (
              <label className="flex cursor-pointer items-center gap-2 text-[12.5px]">
                <Checkbox checked={copy} onChange={setCopy} disabled={busy} />
                {t("iterate.rewind.copy")}
              </label>
            )}
          </div>
        )}
        {withCode && (
          <div className="space-y-1">
            <p className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--cf-text-muted)]">
              {t("iterate.rewind.files", { n: restorable.length, total: listed.length })}
              {loading && <Loader2 size={11} className="animate-spin" />}
            </p>
            <ul className="max-h-[40vh] overflow-y-auto rounded-lg shadow-[inset_0_0_0_1px_var(--cf-border)]">
              {listed.map((file) => {
                const key = keyOf(file);
                const got = read[key];
                const found = got && "file" in got ? got.file : null;
                const open = shown === key;
                // Read the other way round from a turn's review: what is on disk goes, the point comes back.
                const hunks = open && found && !found.binary ? lineHunks(found.after ?? "", found.before ?? "") : [];
                return (
                  <li key={key} className="border-b border-[var(--cf-border)] px-2.5 py-1.5 last:border-b-0">
                    <div className="flex min-w-0 items-center gap-2">
                      <label className="flex shrink-0 cursor-pointer items-center" aria-label={file.path}>
                        <Checkbox
                          checked={!!found && !off.has(key)}
                          disabled={busy || !found}
                          onChange={(on) =>
                            setOff((was) => {
                              const next = new Set(was);
                              if (on) next.delete(key);
                              else next.add(key);
                              return next;
                            })
                          }
                        />
                      </label>
                      <button
                        type="button"
                        disabled={!found || found.binary}
                        aria-expanded={open}
                        onClick={() => setShown(open ? null : key)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      >
                        <ChevronRight size={11} className={`shrink-0 text-[var(--cf-text-faint)] transition-transform ${open ? "rotate-90" : ""}`} />
                        <span title={file.path} className="min-w-0 truncate font-mono text-[11.5px]">
                          {multi && file.repo ? `${file.repo}/` : ""}
                          {file.path}
                        </span>
                      </button>
                      <span className="shrink-0 text-[11px] text-[var(--cf-text-muted)]">
                        {got && "error" in got
                          ? t("iterate.rewind.unreadable")
                          : !found
                            ? ""
                            : found.binary
                              ? t("turnReview.binary")
                              : found.before === null
                                ? t("iterate.rewind.deletes")
                                : found.after === null
                                  ? t("iterate.rewind.recreates")
                                  : t("iterate.rewind.changes")}
                      </span>
                    </div>
                    {got && "error" in got && <p className="mt-1 text-[11px] text-[var(--cf-danger)] [overflow-wrap:anywhere]">{got.error}</p>}
                    {open && found && (
                      <div className="mt-1.5 space-y-1">
                        {hunks.map((hunk) => (
                          <HunkView key={`${hunk.baseStart}:${hunk.bufferStart}`} hunk={hunk} before={found.after ?? ""} after={found.before ?? ""} />
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="text-[12px] leading-snug text-[var(--cf-warning)]">{t("iterate.rewind.ownEdits")}</p>
          </div>
        )}
        {!withCode && files.length > 0 && gone.length === 0 && <p className="text-[12px] text-[var(--cf-text-muted)]">{t("iterate.rewind.filesStay")}</p>}
        <p className="text-[12px] leading-snug text-[var(--cf-text-muted)]">{t("iterate.rewind.notUndone")}</p>
        {error && (
          <p role="alert" className="flex items-start gap-2 text-[12px] text-[var(--cf-danger)]">
            <AlertCircle size={13} className="mt-0.5 shrink-0" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{error}</span>
          </p>
        )}
      </div>
    </ApiModal>
  );
}
