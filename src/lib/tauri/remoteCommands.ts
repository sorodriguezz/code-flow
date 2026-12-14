import { invoke } from "./invoke";
import type {
  ActiveForward,
  ForwardSpec,
  ImportResult,
  ImportedHost,
  ParsedAzureConnection,
  ParsedCommand,
  RemoteGroupRow,
  RemoteHostRow,
  RemoteHostSpec,
  RemoteSnippet,
  RemoteListing,
  RemoteLogEntry,
  RemoteWorkspaceTree,
  HostHold,
  SshKey,
  ScreenLaunch,
  QueueMessage,
  QueueSummary,
  TablePage,
  TableSummary,
  ListPage,
  BlobProperties,
  BlobSnapshot,
  DiscoveredHost,
} from "../../types/remote";

/**
 * IPC surface for the Remote workspace.
 *
 * Kept out of `commands.ts` for the same reason `dbCommands.ts` is: nothing here touches git or
 * takes a repo path. What it does take is a `workspaceId` on the calls that read or create a host
 * or a snippet — those belong to a workspace. Anything addressed by its own id doesn't.
 *
 * **There is no `remoteWriteSession` / `remoteCloseSession`.** A remote session *is* a terminal
 * session — `remoteOpenSession` returns an id for the same registry a local shell lives in — so it
 * is driven by `writeTerminal` / `resizeTerminal` / `closeTerminal` from `commands.ts`. Adding
 * parallel calls here would be two names for one thing, and the pty pane would need a branch to
 * pick between them.
 *
 * **`remoteGetPassword` exists, unlike its database counterpart** — the host editor shows the
 * saved value in its field. Nothing else reads it in the webview: a session has it typed into its
 * prompt by `remoteTypePassword`, which reads and writes it in Rust, and a background `ssh` is
 * handed it once through `SSH_ASKPASS` (`remotes::askpass`).
 */

// ---------- inventory ----------

export const remoteLoadTree = (workspaceId: string) =>
  invoke<RemoteWorkspaceTree>("remote_load_tree", { workspaceId });

export const remoteCreateHost = (
  workspaceId: string,
  name: string,
  groupName: string,
  spec: string,
  color: string,
) => invoke<RemoteHostRow>("remote_create_host", { workspaceId, name, groupName, spec, color });

/** Resolves `true` when the edit changed how the host is reached — its held file session was then
 *  closed, and an open browser should list again. */
export const remoteUpdateHost = (row: RemoteHostRow) => invoke<boolean>("remote_update_host", { row });

export const remoteDeleteHost = (id: string) => invoke<void>("remote_delete_host", { id });

export const remoteDuplicateHost = (id: string) =>
  invoke<RemoteHostRow>("remote_duplicate_host", { id });

export const remoteReorderHosts = (ids: string[]) => invoke<void>("remote_reorder_hosts", { ids });

// ---------- groups ----------

/** Creates an empty folder. Idempotent — the row it returns is the group that now exists, whether
 *  this call made it or found one already carrying the name. */
export const remoteCreateGroup = (workspaceId: string, name: string) =>
  invoke<RemoteGroupRow>("remote_create_group", { workspaceId, name });

/** Renames a group and everything in it. Renaming onto an existing name merges the two. */
export const remoteRenameGroup = (workspaceId: string, from: string, to: string) =>
  invoke<void>("remote_rename_group", { workspaceId, from, to });

/** Deletes the folder. Its hosts move to ungrouped — a folder and the machines in it are not the
 *  same thing, and this never removes the second. */
export const remoteDeleteGroup = (workspaceId: string, name: string) =>
  invoke<void>("remote_delete_group", { workspaceId, name });

// ---------- credentials ----------

/** An empty `password` clears the entry. */
export const remoteSetPassword = (id: string, password: string) =>
  invoke<void>("remote_set_password", { id, password });

export const remoteGetPassword = (id: string) =>
  invoke<string | null>("remote_get_password", { id });

/**
 * Types the host's saved password into one of its sessions, and Enter. Refuses with `NOT_ASKING`
 * (`lib/remote/transfers`) unless the session's last line is a password prompt — at a shell prompt
 * the same keys would run the password as a command — or `force` is set. The password never
 * reaches the webview.
 */
export const remoteTypePassword = (hostId: string, sessionId: string, force = false) =>
  invoke<void>("remote_type_password", { hostId, sessionId, force });

/** Whether a background `ssh` here can be handed a saved password. Where it can't, an SFTP host has
 *  no use for one. */
export const remoteAskpassSupported = () => invoke<boolean>("remote_askpass_supported");

// ---------- sessions ----------

/** Returns a *terminal* session id: drive it with `writeTerminal` / `resizeTerminal` /
 *  `closeTerminal`. */
export const remoteOpenSession = (id: string) => invoke<string>("remote_open_session", { id });

/** A session against an unsaved spec — the host editor's "Test connection". Takes the spec rather
 *  than an id so testing an edit tests the edit, not what is still on disk. */
export const remoteOpenDraftSession = (spec: RemoteHostSpec) =>
  invoke<string>("remote_open_draft_session", { spec });

// ---------- forwards ----------

export const remoteOpenForward = (hostId: string, forward: ForwardSpec) =>
  invoke<ActiveForward>("remote_open_forward", { hostId, forward });

export const remoteCloseForward = (id: string) => invoke<void>("remote_close_forward", { id });

/** Polled rather than pushed: the interesting change — the far end dying — produces no event, and
 *  is noticed by the backend finding the child gone when something asks. */
export const remoteListForwards = () => invoke<ActiveForward[]>("remote_list_forwards");

// ---------- screen ----------

export const remoteOpenScreen = (id: string) => invoke<ScreenLaunch>("remote_open_screen", { id });

// ---------- connections held open ----------

/** What every host is holding open. Polled on the forwards tick — nothing pushes when an `ssh`
 *  dies. A host holding nothing is absent, not present with zeros. */
export const remoteHostHolds = () => invoke<HostHold[]>("remote_host_holds");

/** Releases one host's forwards, screen tunnel, bridge route and file session. **Not its shells** —
 *  those are terminal sessions, ended with `closeTerminal`. */
export const remoteDisconnectHost = (hostId: string) =>
  invoke<void>("remote_disconnect_host", { hostId });

// ---------------------------------------------------------------------------
// Azure Queue and Table storage
// ---------------------------------------------------------------------------
//
// Neither is a file, so neither goes through `remoteListFiles` — these are the two services whose
// content the dual-pane browser has no shape for. See `remotes::cloud::queue` and `::table`.

/** The account's queues, **names only** — every `approximate_count` comes back as -1. The depth is
 *  a request per queue and is fetched after, in batches, by `remoteQueueDepths`. */
export const remoteQueues = (id: string) => invoke<QueueSummary[]>("remote_queues", { id });

/** The depths of a batch of queues, in the order asked. -1 is "this one's metadata read failed",
 *  which is not the same as empty. Batched by the caller so a long account counts up on screen. */
export const remoteQueueDepths = (id: string, queues: string[]) =>
  invoke<number[]>("remote_queue_depths", { id, queues });

/** Reads the front of a queue **without consuming anything**. The default, and the safe one. */
export const remoteQueuePeek = (id: string, queue: string, count: number) =>
  invoke<QueueMessage[]>("remote_queue_peek", { id, queue, count });

/** The destructive read: hides the messages for `visibility` seconds and hands back the pop
 *  receipts that `remoteQueueDeleteMessage` needs. */
export const remoteQueueReceive = (id: string, queue: string, count: number, visibility: number) =>
  invoke<QueueMessage[]>("remote_queue_receive", { id, queue, count, visibility });

export const remoteQueuePut = (id: string, queue: string, text: string) =>
  invoke<void>("remote_queue_put", { id, queue, text });

export const remoteQueueDeleteMessage = (
  id: string,
  queue: string,
  messageId: string,
  popReceipt: string,
) => invoke<void>("remote_queue_delete_message", { id, queue, messageId, popReceipt });

export const remoteQueueClear = (id: string, queue: string) =>
  invoke<void>("remote_queue_clear", { id, queue });

export const remoteQueueCreate = (id: string, queue: string) =>
  invoke<void>("remote_queue_create", { id, queue });

export const remoteQueueRemove = (id: string, queue: string) =>
  invoke<void>("remote_queue_remove", { id, queue });

export const remoteTables = (id: string) => invoke<TableSummary[]>("remote_tables", { id });

export const remoteTableQuery = (
  id: string,
  table: string,
  filter: string,
  select: string,
  fromPartition: string,
  fromRow: string,
) => invoke<TablePage>("remote_table_query", { id, table, filter, select, fromPartition, fromRow });

export const remoteTableUpsert = (id: string, table: string, entity: Record<string, unknown>) =>
  invoke<void>("remote_table_upsert", { id, table, entity });

export const remoteTableDeleteEntity = (
  id: string,
  table: string,
  partition: string,
  rowKey: string,
) => invoke<void>("remote_table_delete_entity", { id, table, partition, rowKey });

export const remoteTableCreate = (id: string, table: string) =>
  invoke<void>("remote_table_create", { id, table });

export const remoteTableRemove = (id: string, table: string) =>
  invoke<void>("remote_table_remove", { id, table });

/** Closes the screen's tunnel. Not the viewer — that is the user's own window. */
export const remoteCloseScreen = (id: string) => invoke<void>("remote_close_screen", { id });

/** Parses an `ssh` command line. `null` when it names no destination — the normal state of a field
 *  being typed into, not an error. Lives in Rust because it is a parser and that is where the tests
 *  are; see `remotes::parse`. */
export const remoteParseSshCommand = (line: string) =>
  invoke<ParsedCommand | null>("remote_parse_ssh_command", { line });

/**
 * Reads one pasted Azure Storage connection string.
 *
 * The three shapes the portal hands out — `AccountName=…;AccountKey=…`, a SAS string with
 * per-service endpoints, and a SAS URL — all come back as the same account. `null` when the text
 * names no account, which is the normal state of a field being typed into.
 *
 * The secret arrives beside the spec rather than inside it: the spec is stored as JSON in the
 * workspace database, so the key goes to the keychain with `remoteSetPassword` instead.
 */
export const remoteParseAzureConnection = (text: string) =>
  invoke<ParsedAzureConnection | null>("remote_parse_azure_connection", { text });

/** What one Azure service answered when its account was checked. Mirrors `cloud::ServiceCheck`. */
export interface CloudServiceCheck {
  service: "blob" | "files" | "queues" | "tables";
  ok: boolean;
  count: number;
  /** What the service said when it refused. */
  error: string;
}

/** Mirrors `cloud::CloudCheck`. */
export interface CloudCheck {
  /** How many things are at the root of every service that answered. */
  count: number;
  /** Azure: every service, answered or not. Empty for S3. */
  services: CloudServiceCheck[];
}

/**
 * Checks that a cloud account answers with the credential it has, and returns how many containers
 * or buckets are at its root — on Azure, service by service, working when any one answers.
 *
 * The Connect button's verb for a kind that has no session to open: a storage account is reached by
 * signed HTTPS, so without this, pressing Connect opened a panel and a *wrong key* looked exactly
 * like an empty account. See `remotes::cloud::check`.
 */
export const remoteCheckCloud = (id: string) => invoke<CloudCheck>("remote_check_cloud", { id });

/** Round-trip time to the host's SSH port, or `null` when there is no direct route — a jump-hosted
 *  machine has none from here, and reporting the bastion's number instead would be a lie. */
export const remotePing = (id: string) => invoke<number | null>("remote_ping", { id });

// ---------- log ----------

/** What was opened against which host, newest first. */
export const remoteListLogs = (workspaceId: string, limit: number) =>
  invoke<RemoteLogEntry[]>("remote_list_logs", { workspaceId, limit });

export const remoteClearLogs = (workspaceId: string) =>
  invoke<void>("remote_clear_logs", { workspaceId });

// ---------- files (SFTP) ----------

/**
 * Lists *one page* of a directory on the far side. An empty `path` means the login directory.
 *
 * `page` carries a prefix filter and the continuation marker from a previous page; omitting it
 * means "from the beginning, unfiltered", which is what every caller but the object browser wants.
 * The service does the filtering wherever it has such a thing — see `remotes::files::ListPage`.
 */
export const remoteListFiles = (hostId: string, path: string, page?: ListPage) =>
  invoke<RemoteListing>("remote_list_files", { hostId, path, page });

/** The local half of the dual pane. Takes no host: it is this machine. */
export const remoteListLocalFiles = (path: string) =>
  invoke<RemoteListing>("remote_list_local_files", { path });

/** Downloads a file, or a whole directory. `id` comes back on `remote:transfer` events, so a
 *  progress bar can tell its own from a previous transfer's arriving late. */
export const remoteDownloadFile = (
  id: string,
  hostId: string,
  remotePath: string,
  localPath: string,
) => invoke<void>("remote_download_file", { id, hostId, remotePath, localPath });

/** Uploads a file, or a whole directory. */
export const remoteUploadFile = (
  id: string,
  hostId: string,
  localPath: string,
  remotePath: string,
) => invoke<void>("remote_upload_file", { id, hostId, localPath, remotePath });

export const remoteMakeDir = (hostId: string, path: string) =>
  invoke<void>("remote_make_dir", { hostId, path });

/** One file or one *empty* directory. Never recursive, on purpose — see `remotes::sftp::remove`. */
export const remoteRemoveFile = (hostId: string, path: string, isDir: boolean) =>
  invoke<void>("remote_remove_file", { hostId, path, isDir });

export const remoteRenameFile = (hostId: string, from: string, to: string) =>
  invoke<void>("remote_rename_file", { hostId, from, to });

export const remoteCloseFiles = (hostId: string) => invoke<void>("remote_close_files", { hostId });

/** A remote file's text, for editing in place. Refused over 5 MB, for binaries and for non-UTF-8. */
export const remoteReadText = (hostId: string, path: string) =>
  invoke<string>("remote_read_text", { hostId, path });

/** Writes the edited text back over the remote file. */
export const remoteWriteText = (hostId: string, path: string, text: string) =>
  invoke<void>("remote_write_text", { hostId, path, text });

/** Asks a running transfer to stop; it rejects with `TRANSFER_CANCELLED` and removes the partial
 *  file it was writing. */
export const remoteCancelTransfer = (id: string) => invoke<void>("remote_cancel_transfer", { id });

/** Which of `paths` already exist — on the host, or on this machine with `local`. Asked of the
 *  service rather than of a listing on screen, which can be stale or one page of many. */
export const remotePathsExist = (hostId: string, paths: string[], local: boolean) =>
  invoke<boolean[]>("remote_paths_exist", { hostId, paths, local });

// ---------- blob storage beyond the seven verbs ----------

/**
 * Deletes a whole container or file share, and everything inside it.
 *
 * Its own command rather than a flag on `remoteRemoveFile`: the ordinary delete is what a selected
 * row and a keypress reach, and this takes every blob under a name with it. The caller is expected
 * to have made the user type that name.
 */
export const remoteDeleteContainer = (hostId: string, path: string) =>
  invoke<void>("remote_delete_container", { hostId, path });

/** Copies a blob server-side. Paste, in other words — the bytes never come through this machine. */
export const remoteBlobCopy = (hostId: string, from: string, to: string) =>
  invoke<void>("remote_blob_copy", { hostId, from, to });

/** Everything the service will say about one blob or container, as name/value rows. */
export const remoteBlobProperties = (hostId: string, path: string) =>
  invoke<BlobProperties>("remote_blob_properties", { hostId, path });

/** Freezes the blob as it is now; resolves to the stamp identifying the snapshot. */
export const remoteBlobSnapshot = (hostId: string, path: string) =>
  invoke<string>("remote_blob_snapshot", { hostId, path });

export const remoteBlobSnapshots = (hostId: string, path: string) =>
  invoke<BlobSnapshot[]>("remote_blob_snapshots", { hostId, path });

export const remoteBlobDeleteSnapshot = (hostId: string, path: string, stamp: string) =>
  invoke<void>("remote_blob_delete_snapshot", { hostId, path, stamp });

/** Puts a snapshot's bytes back over the blob. A copy — Azure has no restore verb. */
export const remoteBlobRestoreSnapshot = (hostId: string, path: string, stamp: string) =>
  invoke<void>("remote_blob_restore_snapshot", { hostId, path, stamp });

/**
 * Every storage account the signed-in Microsoft account can reach, across every subscription.
 *
 * The session is the Azure CLI's (`az login`) — see `remotes::cloud::arm` for why it is borrowed
 * rather than built. No key is fetched and none is stored: the rows come back set to Entra, so the
 * identity that listed the accounts is the one that reads them.
 */
export const remoteDiscoverAzure = (tenant: string) =>
  invoke<DiscoveredHost[]>("remote_discover_azure", { tenant });

// ---------- ~/.ssh/config ----------

/** The identities this machine already has: discovery of `~/.ssh` and the agent. CodeFlow owns no
 *  key store — see `remotes::keys`. */
export const remoteListKeys = () => invoke<SshKey[]>("remote_list_keys");

/** Makes an ed25519 key at `~/.ssh/<name>` with `ssh-keygen`. Refuses a name that exists. */
export const remoteGenerateKey = (name: string, passphrase: string, comment: string) =>
  invoke<SshKey>("remote_generate_key", { name, passphrase, comment });

/** Pageant's pipe (Windows, PuTTY 0.75+), for a host's `IdentityAgent`; `null` when there is none. */
export const remotePageantPipe = () => invoke<string | null>("remote_pageant_pipe");

export interface ImportedPpk {
  /** The OpenSSH key written, when it went to a file. */
  path: string | null;
  comment: string;
  algorithm: string;
}

/** A PuTTY `.ppk` unlocked and handed to OpenSSH — the agent, or a key file beside it. */
export const remoteImportPpk = (path: string, passphrase: string, toAgent: boolean) =>
  invoke<ImportedPpk>("remote_import_ppk", { path, passphrase, toAgent });

/** Spelled out rather than assumed: `~/.ssh/config` is not where it lives on Windows. */
export const remoteSshConfigPath = () => invoke<string>("remote_ssh_config_path");

export const remoteScanSshConfig = () => invoke<ImportedHost[]>("remote_scan_ssh_config");

export const remoteImportSshConfig = (workspaceId: string, names: string[], groupName: string) =>
  invoke<ImportResult>("remote_import_ssh_config", { workspaceId, names, groupName });

// ---------- snippets ----------

export const remoteCreateSnippet = (workspaceId: string, name: string, body: string) =>
  invoke<RemoteSnippet>("remote_create_snippet", { workspaceId, name, body });

export const remoteUpdateSnippet = (snippet: RemoteSnippet) =>
  invoke<void>("remote_update_snippet", { snippet });

export const remoteDeleteSnippet = (id: string) => invoke<void>("remote_delete_snippet", { id });
