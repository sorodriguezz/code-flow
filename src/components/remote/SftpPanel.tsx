import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  File as FileIcon,
  FileCode2,
  Folder,
  FolderPlus,
  HardDrive,
  Link2,
  Loader2,
  Pencil,
  RefreshCw,
  Server,
  Trash2,
} from "lucide-react";
import { EmptyState } from "../common/EmptyState";
import { ResizeHandle } from "../common/ResizeHandle";
import { TransferBar, formatSize, joinRemote, parentRemote } from "./remoteChrome";
import { conflictQuestions } from "./transferQuestions";
import { RemoteFileEditor } from "./RemoteFileEditor";
import { offerHostKeyTrust, useRemoteStore, useHostContentChanged } from "../../state/remoteStore";
import { useLayoutStore } from "../../state/layoutStore";
import { confirmAction } from "../../state/confirmStore";
import { promptAction } from "../../state/promptStore";
import { pushErrorToast } from "../../state/toastStore";
import { useT } from "../../state/languageStore";
import { onRemoteTransfer, type RemoteTransferEvent } from "../../lib/tauri/events";
import { DRAG_THRESHOLD, setDragCursor } from "../../lib/pointerDrag";
import {
  remoteCancelTransfer,
  remoteCloseFiles,
  remoteDownloadFile,
  remoteListFiles,
  remoteListLocalFiles,
  remoteMakeDir,
  remotePathsExist,
  remoteRemoveFile,
  remoteRenameFile,
  remoteUploadFile,
} from "../../lib/tauri/remoteCommands";
import { isCancelled, resolveTransfers } from "../../lib/remote/transfers";
import type { RemoteFile, RemoteListing } from "../../types/remote";
import { riseDelay } from "../../lib/rise";

/**
 * Files, both sides at once.
 *
 * **Two panes rather than one.** A single browser with a "switch to local" toggle is smaller to
 * build and worse to use: a transfer is a statement about *two* places, and you cannot check you are
 * putting the file in the right directory if only one of them is on screen. This is why every FTP
 * client that has survived looks like this.
 *
 * Both halves render from one shape and one component — see `sftp::list_local` for why the backend
 * hands local entries back in the remote entry's clothing. The permission string under each name is
 * the detail worth keeping from Termius: it is the answer to "why did that upload fail", and it
 * costs a line that was empty anyway.
 *
 * **The transfer buttons are the middle column.** Direction is chosen by which way the arrow points,
 * not by which pane you started in — which means the same click means the same thing regardless of
 * where the selection happens to be.
 */
export interface SftpPanelProps {
  hostId: string;
  /**
   * Where the remote pane opens, and what its Home button goes back to. Empty means the far side
   * decides — the login directory over SFTP, the bucket list on S3.
   *
   * It exists for the Azure account panel, whose Blob and Files pages are the same browser pointed
   * at `/blob` and `/files`: the service is the first segment of the path (see
   * `remotes::cloud::account`), so "which service" and "which directory" are one question and one
   * component answers both.
   */
  root?: string;
  /** What the remote pane calls itself. Defaults to the host's name. */
  title?: string;
}

export function SftpPanel({ hostId, root = "", title }: SftpPanelProps) {
  const width = useLayoutStore((s) => s.sizes.remoteSftpLocalWidth);
  const setSize = useLayoutStore((s) => s.setSize);
  const commitSize = useLayoutStore((s) => s.commitSize);
  const host = useRemoteStore((s) => s.hosts.find((entry) => entry.id === hostId) ?? null);
  const t = useT();

  const [local, setLocal] = useState<RemoteListing | null>(null);
  const [remote, setRemote] = useState<RemoteListing | null>(null);
  const [localPath, setLocalPath] = useState("");
  const [remotePath, setRemotePath] = useState("");
  const [localPick, setLocalPick] = useState<RemoteFile | null>(null);
  const [remotePick, setRemotePick] = useState<RemoteFile | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<RemoteTransferEvent | null>(null);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  /** Identifies this pane's transfer, so a late event from a previous one is ignored rather than
   *  jerking the bar backwards.
   *
   *  Prefixed with a per-instance id, because two of these panels can be alive at once: the Azure
   *  account panel keeps Blob and Files mounted side by side, and a counter that restarted at zero
   *  in each would have both bars move for one transfer. */
  const transferId = useRef(0);
  const paneId = useId();
  /**
   * The entry being dragged and which side it came from.
   *
   * Pointer-driven, like every other drag in this app — Tauri's webview swallows HTML5 `dragstart`
   * entirely (see `lib/pointerDrag`). Held as state rather than a ref because the target pane
   * highlights while it is set.
   */
  const [dragging, setDragging] = useState<{ side: "local" | "remote"; entry: RemoteFile } | null>(
    null,
  );
  const [dropSide, setDropSide] = useState<"local" | "remote" | null>(null);
  /** The remote file open in the editor dialog. */
  const [editing, setEditing] = useState<RemoteFile | null>(null);

  // A release anywhere ends it, including over chrome that is not a drop target.
  useEffect(() => {
    const cancel = () => {
      setDragging(null);
      setDropSide(null);
      setDragCursor(false);
    };
    window.addEventListener("pointerup", cancel);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointerup", cancel);
      window.removeEventListener("pointercancel", cancel);
    };
  }, []);

  useEffect(() => {
    // Unmounted before the subscription resolves, the cleanup had nothing to call yet and the
    // listener stayed for the life of the window: it is dropped as soon as it arrives instead.
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void onRemoteTransfer((event) => {
      if (event.id === `${paneId}-${transferId.current}`) setProgress(event);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const loadLocal = useCallback(async (path: string) => {
    try {
      const listing = await remoteListLocalFiles(path);
      setLocal(listing);
      setLocalPath(listing.path);
      setLocalPick(null);
    } catch (error) {
      pushErrorToast(String(error));
    }
  }, []);

  const loadRemote = useCallback(
    async (path: string) => {
      try {
        const listing = await remoteListFiles(hostId, path);
        setRemote(listing);
        setRemotePath(listing.path);
        setRemotePick(null);
        setRemoteError(null);
      } catch (error) {
        // Kept in the pane rather than thrown as a toast: an SFTP failure is almost always about
        // *this host* — a key with a passphrase the agent doesn't have, a server with the subsystem
        // disabled — and the message belongs where the user is looking, next to a Retry.
        setRemoteError(String(error));
        // A host `known_hosts` has never seen is the one of those the app can fix: ask about its
        // key, and list again once it is trusted.
        offerHostKeyTrust(error, hostId, () => void loadRemote(path));
      }
    },
    [hostId],
  );

  useEffect(() => {
    void loadLocal("");
    void loadRemote(root);
  }, [loadLocal, loadRemote, root]);

  // A chat's model changed something on this host: the remote pane lists again where it is.
  useHostContentChanged(hostId, () => void loadRemote(remotePath));

  // A save that changed how this host is reached closed the session the listing came from, so the
  // pane lists again — from the top, since the directory it was in belongs to the old address.
  const epoch = useRemoteStore((s) => s.connectionEpoch[hostId] ?? 0);
  const seenEpoch = useRef(epoch);
  useEffect(() => {
    if (epoch === seenEpoch.current) return;
    seenEpoch.current = epoch;
    void loadRemote(root);
  }, [epoch, loadRemote, root]);

  /** Retry drops whatever file session is held first: the one that failed may be dead, and asking it
   *  again was what kept a browser broken after a laptop slept. */
  const retry = async () => {
    await remoteCloseFiles(hostId).catch(() => {});
    await loadRemote(root);
  };

  /** The transfer the bar's cancel stops — `null` between transfers, including while the overwrite
   *  question is still open, when there is nothing running to stop. */
  const running = useRef<string | null>(null);

  /**
   * Moves `pick` in `direction`. Directories included — the backend walks them.
   *
   * Takes the entry rather than reading the selection, so a drop can transfer what was dragged
   * even when it is not what is selected.
   */
  const transfer = async (direction: "up" | "down", pick: RemoteFile | null) => {
    if (!pick || busy) return;
    const up = direction === "up";
    let started = false;
    setBusy(true);
    setProgress(null);
    try {
      // Asked before anything moves: every transport truncates what is at the destination.
      const plan = await resolveTransfers(
        [{ source: pick.path, name: pick.name, isDir: pick.is_dir, dir: up ? remotePath : localPath }],
        (paths) => remotePathsExist(hostId, paths, !up),
        conflictQuestions,
        up ? joinRemote : joinLocal,
      );
      const item = plan?.[0];
      if (!item) return;
      const id = `${paneId}-${++transferId.current}`;
      running.current = id;
      started = true;
      if (up) await remoteUploadFile(id, hostId, item.source, item.dest);
      else await remoteDownloadFile(id, hostId, item.source, item.dest);
    } catch (error) {
      // A cancel is the user's own doing; the partial file is already gone.
      if (!isCancelled(error)) pushErrorToast(String(error));
    } finally {
      running.current = null;
      setBusy(false);
      setProgress(null);
      // However it ended, the pane it was going to is re-read: a cancel or a failure part way
      // through a folder still leaves the files that did arrive.
      if (started && up) void loadRemote(remotePath);
      else if (started) void loadLocal(localPath);
    }
  };

  // ⌘U uploads the file picked on the local side — the → between the panes.
  const panelRef = useRef<HTMLDivElement>(null);
  useShortcutHandlers(
    {
      "remote.sftpUpload": () => {
        if (!localPick || busy) return false;
        void transfer("up", localPick);
      },
    },
    { root: panelRef },
  );

  if (!host) return <EmptyState icon={Server} title={t("remote.hostGone")} />;

  return (
    // The SFTP keys' scope (`remote.sftp`): ⌘↑, ⌘⇧N, ⌘U. Focusable as a whole, so a click on a
    // pane's chrome keeps them live.
    <div ref={panelRef} data-shortcut-scope="remote.sftp" tabIndex={-1} className="flex h-full min-h-0 flex-col outline-none">
      <div className="flex min-h-0 flex-1">
      <div style={{ width }} className="flex min-w-0 shrink-0 flex-col">
        <FilePane
          icon={HardDrive}
          title={t("remote.sftpLocal")}
          listing={local}
          selected={localPick}
          onSelect={setLocalPick}
          onOpen={(entry) => void loadLocal(entry.path)}
          onUp={() => void loadLocal(parentLocal(localPath))}
          onRefresh={() => void loadLocal(localPath)}
          onDragStart={(entry) => setDragging({ side: "local", entry })}
          // Only the *other* side is a drop target: dropping a file back where it came from is a
          // copy onto itself, and the backend would truncate it before reading it.
          dropTarget={dragging?.side === "remote"}
          dropActive={dropSide === "local"}
          onDragOver={() => dragging?.side === "remote" && setDropSide("local")}
          onDrop={() => {
            if (dragging?.side === "remote") void transfer("down", dragging.entry);
            setDragging(null);
            setDropSide(null);
          }}
        />
      </div>

      <ResizeHandle
        axis="x"
        value={width}
        min={240}
        max={900}
        onChange={(value) => setSize("remoteSftpLocalWidth", value)}
        onCommit={(value) => void commitSize("remoteSftpLocalWidth", value)}
      />

      <div className="flex shrink-0 flex-col items-center justify-center gap-2 px-1">
        <TransferButton
          icon={ArrowRight}
          label={t("remote.sftpUpload")}
          disabled={!localPick || busy}
          onClick={() => void transfer("up", localPick)}
        />
        <TransferButton
          icon={ArrowLeft}
          label={t("remote.sftpDownload")}
          disabled={!remotePick || busy}
          onClick={() => void transfer("down", remotePick)}
        />
        {busy && <Loader2 size={12} className="animate-spin text-[var(--cf-text-muted)]" />}
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        {remoteError ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <Server size={24} className="text-[var(--cf-danger)]" />
            <p className="max-w-md whitespace-pre-wrap text-[12px] leading-relaxed text-[var(--cf-text-muted)]">
              {remoteError}
            </p>
            <button
              type="button"
              onClick={() => void retry()}
              className="flex items-center gap-1.5 rounded-md border border-[var(--cf-border)] px-3 py-1.5 text-[12px] hover:border-[var(--cf-accent)] hover:text-[var(--cf-accent)]"
            >
              <RefreshCw size={13} />
              {t("remote.retry")}
            </button>
          </div>
        ) : (
          <FilePane
            icon={Server}
            title={title ?? host.name}
            listing={remote}
            selected={remotePick}
            onSelect={setRemotePick}
            onOpen={(entry) => void loadRemote(entry.path)}
            onEdit={setEditing}
            onUp={() => void loadRemote(parentRemote(remotePath))}
            onRefresh={() => void loadRemote(remotePath)}
            onDragStart={(entry) => setDragging({ side: "remote", entry })}
            dropTarget={dragging?.side === "local"}
            dropActive={dropSide === "remote"}
            onDragOver={() => dragging?.side === "local" && setDropSide("remote")}
            onDrop={() => {
              if (dragging?.side === "local") void transfer("up", dragging.entry);
              setDragging(null);
              setDropSide(null);
            }}
            onMakeDir={async (name) => {
              try {
                await remoteMakeDir(hostId, joinRemote(remotePath, name));
                await loadRemote(remotePath);
              } catch (error) {
                pushErrorToast(String(error));
              }
            }}
            onRename={async (entry, name) => {
              try {
                // Renaming *is* moving in SFTP, so the destination is built from the directory the
                // pane is in rather than from the entry's own path — which is what makes a name
                // with a `/` in it fail loudly instead of silently relocating the file.
                await remoteRenameFile(hostId, entry.path, joinRemote(remotePath, name));
                await loadRemote(remotePath);
              } catch (error) {
                pushErrorToast(String(error));
              }
            }}
            onDelete={async (entry) => {
              if (!(await confirmAction(t("remote.sftpConfirmDelete", { name: entry.name }))))
                return;
              try {
                await remoteRemoveFile(hostId, entry.path, entry.is_dir);
                await loadRemote(remotePath);
              } catch (error) {
                pushErrorToast(String(error));
              }
            }}
          />
        )}
      </div>
      </div>

      {editing && (
        <RemoteFileEditor
          hostId={hostId}
          entry={editing}
          onClose={() => {
            setEditing(null);
            void loadRemote(remotePath);
          }}
        />
      )}

      {progress && (
        <TransferBar
          progress={progress}
          onCancel={() => running.current && void remoteCancelTransfer(running.current)}
        />
      )}
    </div>
  );
}

function TransferButton({
  icon: Icon,
  label,
  disabled,
  onClick,
}: {
  icon: typeof ArrowRight;
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--cf-border)] text-[var(--cf-text-muted)] transition-colors hover:border-[var(--cf-accent)] hover:text-[var(--cf-accent)] disabled:opacity-30 disabled:hover:border-[var(--cf-border)] disabled:hover:text-[var(--cf-text-muted)]"
    >
      <Icon size={14} />
    </button>
  );
}

function FilePane({
  icon: Icon,
  title,
  listing,
  selected,
  onSelect,
  onOpen,
  onEdit,
  onUp,
  onRefresh,
  onMakeDir,
  onDelete,
  onRename,
  onDragStart,
  dropTarget,
  dropActive,
  onDragOver,
  onDrop,
}: {
  icon: typeof Server;
  title: string;
  listing: RemoteListing | null;
  selected: RemoteFile | null;
  onSelect: (entry: RemoteFile) => void;
  onOpen: (entry: RemoteFile) => void;
  /** Opens a file in the editor dialog — the remote side only. A double-click does it too. */
  onEdit?: (entry: RemoteFile) => void;
  onUp: () => void;
  onRefresh: () => void;
  /** Only the remote side offers these — the local one has Finder/Explorer, which is better at it. */
  onMakeDir?: (name: string) => void;
  onDelete?: (entry: RemoteFile) => void;
  onRename?: (entry: RemoteFile, name: string) => void;
  onDragStart: (entry: RemoteFile) => void;
  /** Whether a drag is in flight *from the other pane*. */
  dropTarget: boolean;
  dropActive: boolean;
  onDragOver: () => void;
  onDrop: () => void;
}) {
  const t = useT();
  const press = useRef<{ x: number; y: number; entry: RemoteFile } | null>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const makeDir = () =>
    onMakeDir &&
    void promptAction(t("remote.sftpNewFolder"), {
      confirmLabel: t("common.create"),
    }).then((name) => name && onMakeDir(name));
  // The pane with the focus answers first; with the focus on neither, the remote one (the newer).
  // The local side has no «Nueva carpeta» of its own, so it lets ⌘⇧N go on to the remote side.
  useShortcutHandlers(
    {
      "remote.sftpUp": (event) => {
        // ⌘↑ in a field is the field's: the caret to the start.
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return false;
        onUp();
      },
      "remote.sftpNewFolder": () => {
        if (!onMakeDir) return false;
        makeDir();
      },
    },
    { root: paneRef },
  );

  return (
    <div
      ref={paneRef}
      onPointerEnter={onDragOver}
      onPointerUp={onDrop}
      className={`flex h-full min-h-0 flex-col ${
        dropActive ? "ring-1 ring-inset ring-[var(--cf-accent)]" : ""
      } ${dropTarget && !dropActive ? "ring-1 ring-inset ring-[var(--cf-accent)]/30" : ""}`}
    >
      <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--cf-border)] px-2 py-1.5">
        <Icon size={13} className="shrink-0 text-[var(--cf-text-muted)]" />
        <span className="shrink-0 text-[12px] font-medium text-[var(--cf-text)]">{title}</span>
        <span className="min-w-0 flex-1 truncate text-right font-mono text-[11px] text-[var(--cf-text-muted)]">
          {listing?.path ?? ""}
        </span>
        <button
          type="button"
          onClick={onUp}
          title={t("remote.sftpUp")}
          aria-label={t("remote.sftpUp")}
          className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-md shrink-0 text-[var(--cf-text-muted)] hover:text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
        >
          <ChevronRight size={13} className="-rotate-90" />
        </button>
        {onMakeDir && (
          <button
            type="button"
            onClick={makeDir}
            title={t("remote.sftpNewFolder")}
            aria-label={t("remote.sftpNewFolder")}
            className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-md shrink-0 text-[var(--cf-text-muted)] hover:text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
          >
            <FolderPlus size={13} />
          </button>
        )}
        <button
          type="button"
          onClick={onRefresh}
          title={t("remote.refresh")}
          aria-label={t("remote.refresh")}
          className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-md shrink-0 text-[var(--cf-text-muted)] hover:text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
        >
          <RefreshCw size={12} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {listing === null ? (
          <div className="flex h-full items-center justify-center">
            <Loader2 size={16} className="animate-spin text-[var(--cf-text-muted)]" />
          </div>
        ) : listing.entries.length === 0 ? (
          <p className="px-3 py-8 text-center text-[12px] text-[var(--cf-text-muted)]">
            {t("remote.sftpEmpty")}
          </p>
        ) : (
          listing.entries.map((entry, at) => (
            <div
              key={entry.path}
              role="button"
              tabIndex={0}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                press.current = { x: e.clientX, y: e.clientY, entry };
              }}
              onPointerMove={(e) => {
                const start = press.current;
                if (!start) return;
                // The button has to still be down. Without this, a press that ended anywhere this
                // row never heard about — over the other pane, over the toolbar, outside the
                // window — leaves the row armed, and the next *hover* across it starts a drag of
                // whatever was clicked before. That is not a hypothetical: it left the grabbing
                // cursor stuck on, ate the second click of a double-click so folders wouldn't
                // open, and turned a plain click on the far pane into a real transfer.
                if (e.buttons === 0) {
                  press.current = null;
                  return;
                }
                if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_THRESHOLD) return;
                press.current = null;
                setDragCursor(true);
                onDragStart(start.entry);
              }}
              // Disarms with the release that ends the click, so the guard above is the backstop
              // rather than the only thing holding this together.
              onPointerUp={() => {
                press.current = null;
              }}
              onPointerCancel={() => {
                press.current = null;
              }}
              onClick={() => onSelect(entry)}
              onDoubleClick={() => (entry.is_dir ? onOpen(entry) : onEdit?.(entry))}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  entry.is_dir ? onOpen(entry) : onSelect(entry);
                }
              }}
              style={riseDelay(at)}
              className={`cf-rise group flex cursor-default items-center gap-2 px-2 py-1 outline-none ${
                selected?.path === entry.path
                  ? "bg-[var(--cf-accent-soft)]"
                  : "hover:bg-[var(--cf-hover)]"
              }`}
            >
              <span className="shrink-0 text-[var(--cf-text-muted)]">
                {entry.is_link ? (
                  <Link2 size={13} />
                ) : entry.is_dir ? (
                  <Folder size={13} className="text-[var(--cf-accent)]" />
                ) : (
                  <FileIcon size={13} />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] text-[var(--cf-text)]">{entry.name}</span>
                {/* Under the name, the way Termius does it — and it is the answer to "why did that
                    upload fail", which is otherwise a trip to the shell. */}
                <span className="block truncate font-mono text-[10.5px] text-[var(--cf-text-muted)]">
                  {entry.permissions}
                </span>
              </span>
              {!entry.is_dir && (
                <span className="shrink-0 tabular-nums text-[11px] text-[var(--cf-text-muted)]">
                  {formatSize(entry.size)}
                </span>
              )}
              <span className="flex shrink-0 gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                {onEdit && !entry.is_dir && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onEdit(entry);
                    }}
                    aria-label={t("remote.editFile")}
                    title={t("remote.editFile")}
                    className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
                  >
                    <FileCode2 size={12} />
                  </button>
                )}
                {onRename && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void promptAction(t("remote.sftpRename"), {
                        initial: entry.name,
                        confirmLabel: t("remote.objRenameConfirm"),
                      }).then((name) => name && name !== entry.name && onRename(entry, name));
                    }}
                    aria-label={t("remote.sftpRename")}
                    title={t("remote.sftpRename")}
                    className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
                  >
                    <Pencil size={12} />
                  </button>
                )}
                {onDelete && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDelete(entry);
                    }}
                    aria-label={t("common.delete")}
                    title={t("common.delete")}
                    className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:text-[var(--cf-danger)] hover:bg-[var(--cf-hover)]"
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

/** Local paths use whichever separator the listing came back with, so this works on both. */
function joinLocal(dir: string, name: string): string {
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
}

function parentLocal(path: string): string {
  const sep = path.includes("\\") && !path.includes("/") ? "\\" : "/";
  const trimmed = path.replace(/[\\/]+$/, "");
  const cut = trimmed.lastIndexOf(sep);
  // On Windows the parent of `C:\x` is `C:\`, which needs the separator kept or it becomes the
  // drive-relative `C:` — a different directory entirely.
  if (cut <= 0) return sep;
  const parent = trimmed.slice(0, cut);
  return /^[a-z]:$/i.test(parent) ? `${parent}\\` : parent;
}

