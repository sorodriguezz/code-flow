import { invoke } from "./invoke";
import type {
  ApiCollection,
  ApiCookie,
  ApiEnvironment,
  ApiFolder,
  ApiHistoryEntry,
  ApiRequestRow,
  ApiTree,
  GrpcCallRequest,
  GrpcDescribeRequest,
  GrpcResponse,
  GrpcServiceInfo,
  HttpResponse,
  HttpSendRequest,
  MqttConnectRequest,
  SocketIoConnectRequest,
  WsConnectRequest,
} from "../../types/api";

/**
 * IPC surface for the built-in API client.
 *
 * Kept out of `commands.ts` because it's a self-contained feature: nothing here touches git or
 * takes a repo path. What it does take is a `workspaceId`, on the calls that read or create a
 * collection, an environment, a history entry or a cookie — those belong to a workspace.
 * Anything addressed by its own id doesn't: the row already knows which workspace it is in.
 *
 * The split of responsibility is deliberate: **the backend is a transport, not a model.** It
 * never reads a collection, resolves a variable, or applies auth that could be expressed as a
 * header — the frontend interpolates `{{vars}}`, runs the pre-request script and builds the
 * final headers, then hands the backend a fully-resolved request. The exceptions are the two
 * things a webview genuinely can't do: schemes that need the server's challenge or a canonical
 * signing form (Digest, AWS SigV4), and raw sockets (WS/MQTT/gRPC).
 */

// ---------- tree: collections ----------

/**
 * One workspace's collections, folders and requests in one round trip; the UI nests them
 * client-side. Folders and requests come back scoped through their collection.
 */
export const apiLoadTree = (workspaceId: string) => invoke<ApiTree>("api_load_tree", { workspaceId });

export const apiCreateCollection = (workspaceId: string, name: string) =>
  invoke<ApiCollection>("api_create_collection", { workspaceId, name });

export const apiUpdateCollection = (collection: ApiCollection) =>
  invoke<void>("api_update_collection", { collection });

export const apiDeleteCollection = (id: string) => invoke<void>("api_delete_collection", { id });

/** Deep-copies a collection (folders + requests) under a new id. */
export const apiDuplicateCollection = (id: string) =>
  invoke<ApiCollection>("api_duplicate_collection", { id });

/** Puts a collection on every workspace's shelf, or takes it back off.
 *
 *  Its own command rather than a field on `apiUpdateCollection`, which fires on every debounced
 *  edit of the collection's settings — a scope that could ride along with a renamed header is a
 *  scope that moves by accident. */
/** With `workspaces`, onto those shelves only (`global` on) — see `db::scope_shares`. */
export const apiSetCollectionScope = (id: string, global: boolean, workspaces: string[] | null = null) =>
  invoke<void>("api_set_collection_scope", { id, global, workspaces });

/** Moves a collection to another workspace and files it there. Carries the share row's workspace
 *  with it, so a shared collection keeps syncing into the right place. */
export const apiMoveCollectionToWorkspace = (id: string, workspaceId: string) =>
  invoke<void>("api_move_collection_to_workspace", { id, workspaceId });

// ---------- tree: folders ----------

export const apiCreateFolder = (collectionId: string, parentId: string | null, name: string) =>
  invoke<ApiFolder>("api_create_folder", { collectionId, parentId, name });

export const apiUpdateFolder = (folder: ApiFolder) => invoke<void>("api_update_folder", { folder });

export const apiDeleteFolder = (id: string) => invoke<void>("api_delete_folder", { id });

// ---------- tree: requests ----------

export const apiCreateRequest = (
  collectionId: string,
  folderId: string | null,
  name: string,
  protocol: string,
  spec: string,
) => invoke<ApiRequestRow>("api_create_request", { collectionId, folderId, name, protocol, spec });

/** Resolves with the new `updated_at` the backend stamped — the version an open tab is now on. */
export const apiUpdateRequest = (request: ApiRequestRow) =>
  invoke<string>("api_update_request", { request });

export const apiDeleteRequest = (id: string) => invoke<void>("api_delete_request", { id });

export const apiDuplicateRequest = (id: string) =>
  invoke<ApiRequestRow>("api_duplicate_request", { id });

/** Every row a move stamped, and the `updated_at` they all carry now — mirrors `MoveOutcome`. */
export interface MoveOutcome {
  stamp: string;
  folders: string[];
  requests: string[];
}

/**
 * Reparents/reorders one node after a drag. `kind` is `"folder"` or `"request"`; `parentId` is
 * the destination folder (`null` = collection root). The backend renumbers `sort_order` for the
 * destination's children so the list stays dense — the UI only supplies the target index.
 *
 * Every row whose place changed is stamped, so the move reaches the other members of a shared
 * collection; the stamps come back so an open tab can move with its own drag.
 */
export const apiMoveNode = (
  kind: "folder" | "request",
  id: string,
  collectionId: string,
  parentId: string | null,
  index: number,
) => invoke<MoveOutcome>("api_move_node", { kind, id, collectionId, parentId, index });

/** Reorders whole collections in the sidebar. */
export const apiReorderCollections = (workspaceId: string, ids: string[]) =>
  invoke<void>("api_reorder_collections", { workspaceId, ids });

// ---------- environments ----------

export const apiListEnvironments = (workspaceId: string) =>
  invoke<ApiEnvironment[]>("api_list_environments", { workspaceId });

export const apiCreateEnvironment = (workspaceId: string, name: string) =>
  invoke<ApiEnvironment>("api_create_environment", { workspaceId, name });

export const apiUpdateEnvironment = (environment: ApiEnvironment) =>
  invoke<void>("api_update_environment", { environment });

/** No-op on a Globals row — it's always in scope for its workspace and can't be removed. */
export const apiDeleteEnvironment = (id: string) => invoke<void>("api_delete_environment", { id });

export const apiDuplicateEnvironment = (id: string) =>
  invoke<ApiEnvironment>("api_duplicate_environment", { id });

// ---------- history ----------

/** The history list without the `snapshot` blob.
 *
 * The sidebar only ever draws the method, URL, status and duration, but every row carries the full
 * request-and-response JSON of that send — so hydrating 500 of them parsed several MB on the UI
 * thread the first time the API workspace opened. Rows come back with `snapshot: ""`, which means
 * "not loaded here", never "this send had no request": `apiGetHistorySnapshot` fetches the real one
 * for the entry the user actually clicks. Nothing is dropped from the database and a replay still
 * restores byte for byte. */
export const apiListHistoryMeta = (workspaceId: string, limit: number) =>
  invoke<ApiHistoryEntry[]>("api_list_history_meta", { workspaceId, limit });

/** One entry's stored snapshot. `null` means the row is gone — deleted, or evicted by the hard cap
 * while its list row was still on screen — which is not the same answer as an empty string. */
export const apiGetHistorySnapshot = (id: string) =>
  invoke<string | null>("api_get_history_snapshot", { id });

/** The auth blocks and variable lists in scope for a send, as JSON — see `historySecrets`. */
export interface HistorySecrets {
  auths: string[];
  variables: string[];
}

/** The workspace comes from the entry itself, and is what the trim-to-limit is counted within.
 *
 * Stored **without its credentials**: sensitive headers keep their name with `•••`, and every
 * credential among `secrets` is scrubbed wherever it appears. Resolves to the entry as stored. */
export const apiAddHistory = (entry: ApiHistoryEntry, secrets: HistorySecrets) =>
  invoke<ApiHistoryEntry>("api_add_history", { entry, secrets });

export const apiDeleteHistory = (id: string) => invoke<void>("api_delete_history", { id });

export const apiClearHistory = (workspaceId: string) =>
  invoke<void>("api_clear_history", { workspaceId });

// ---------- cookies ----------

export const apiListCookies = (workspaceId: string) =>
  invoke<ApiCookie[]>("api_list_cookies", { workspaceId });

/** Upserts on `(workspace_id, domain, path, name)` — the same cookie in two workspaces is two rows. */
export const apiUpsertCookie = (cookie: ApiCookie) => invoke<void>("api_upsert_cookie", { cookie });

export const apiDeleteCookie = (id: string) => invoke<void>("api_delete_cookie", { id });

export const apiClearCookies = (workspaceId: string) =>
  invoke<void>("api_clear_cookies", { workspaceId });

// ---------- import ----------

/** One imported tree, already row-shaped: auth, variables and specs are the JSON the columns store. */
export interface ImportTreePayload {
  /** `postman`, `openapi`, `bruno`… — recorded as the origin of every script the import brings. */
  format: string;
  collections: ImportTreeCollection[];
  environments: { name: string; variables: string }[];
}

export interface ImportTreeCollection {
  name: string;
  description: string;
  auth: string;
  pre_script: string;
  post_script: string;
  variables: string;
  items: ImportTreeItem[];
}

export type ImportTreeItem =
  | {
      kind: "folder";
      name: string;
      description: string;
      auth: string;
      pre_script: string;
      post_script: string;
      items: ImportTreeItem[];
    }
  | { kind: "request"; name: string; protocol: string; spec: string };

export interface ImportTreeOutcome {
  collection_ids: string[];
  environment_ids: string[];
  folders: number;
  requests: number;
}

/** The whole tree in one transaction — a failure part way creates nothing. */
export const apiImportTree = (workspaceId: string, payload: ImportTreePayload) =>
  invoke<ImportTreeOutcome>("api_import_tree", { workspaceId, payload });

// ---------- script trust ----------

/** One row of `api_script_trust`. See `src-tauri/src/db/api_trust.rs`. */
export interface ScriptTrustRow {
  /** Lowercase hex SHA-256 of the script's exact text. */
  hash: string;
  trusted: boolean;
  /** `authored` | `approved` | `migration` | `shared` | `import:<format>`. */
  origin: string;
}

export const apiScriptTrustLookup = (hashes: string[]) =>
  invoke<ScriptTrustRow[]>("api_script_trust_lookup", { hashes });

/** Trust only ratchets up — nothing recorded here can demote a trusted script. */
export const apiScriptTrustRecord = (entries: ScriptTrustRow[]) =>
  invoke<void>("api_script_trust_record", { entries });

// ---------- credentials in the OS credential store ----------

/** What moving the stored credentials into the OS credential store did — mirrors `SealReport`. */
export interface SealReport {
  sealed: number;
  failed: number;
  history: number;
  skipped: boolean;
}

/** Moves whatever is still stored in the clear into the OS credential store. Cheap once done. */
export const apiSealStoredSecrets = () => invoke<SealReport>("api_seal_stored_secrets");

/** `api_open_tabs:<workspace>` with every draft's credentials put back; `null` when never saved. */
export const apiLoadOpenTabs = (workspaceId: string) =>
  invoke<string | null>("api_load_open_tabs", { workspaceId });

/** Persists the open tabs with their drafts' credentials moved into the credential store. */
export const apiSaveOpenTabs = (workspaceId: string, value: string) =>
  invoke<void>("api_save_open_tabs", { workspaceId, value });

/** `api_settings` with every client certificate's passphrase put back. */
export const apiLoadSettings = () => invoke<string | null>("api_load_settings");

/** Writes `api_settings` with the passphrases moved into the credential store, and tells every
 *  window, as `setSetting` does. */
export const apiSaveSettings = (value: string) => invoke<void>("api_save_settings", { value });

// ---------- HTTP / GraphQL ----------

/** Sends one fully-resolved request. Rejects with a human-readable string on transport failure. */
export const apiSendHttp = (request: HttpSendRequest) =>
  invoke<HttpResponse>("api_send_http", { request });

/** Cancels an in-flight send. `id` is the token passed alongside the request. */
export const apiCancelHttp = (id: string) => invoke<void>("api_cancel_http", { id });

/** Same as `apiSendHttp` but registered under a cancellation token. */
export const apiSendHttpTracked = (id: string, request: HttpSendRequest) =>
  invoke<HttpResponse>("api_send_http_tracked", { id, request });

/**
 * The browser leg of an OAuth 2 redirect grant: binds the registered loopback redirect, opens the
 * authorization URL in the system browser and resolves with the redirect's parameters once their
 * `state` matched. Cancel it with `apiCancelHttp(id)`.
 */
export const apiOAuthAuthorize = (request: {
  id: string;
  authorizeUrl: string;
  redirectUri: string;
  state: string;
  implicit: boolean;
}) => invoke<[string, string][]>("api_oauth_authorize", request);

// ---------- WebSocket / Socket.IO ----------

/** Opens a connection and returns its id; frames arrive on the `api:stream-message` event. */
export const apiWsConnect = (id: string, request: WsConnectRequest) =>
  invoke<void>("api_ws_connect", { id, request });

export const apiWsSend = (id: string, payload: string, binary: boolean) =>
  invoke<void>("api_ws_send", { id, payload, binary });

export const apiSocketioConnect = (id: string, request: SocketIoConnectRequest) =>
  invoke<void>("api_socketio_connect", { id, request });

/** Emits a Socket.IO event. `payloadJson` must be a JSON value (object, array or scalar). */
export const apiSocketioEmit = (id: string, event: string, payloadJson: string) =>
  invoke<void>("api_socketio_emit", { id, event, payloadJson });

// ---------- MQTT ----------

export const apiMqttConnect = (id: string, request: MqttConnectRequest) =>
  invoke<void>("api_mqtt_connect", { id, request });

export const apiMqttPublish = (
  id: string,
  topic: string,
  payload: string,
  qos: number,
  retain: boolean,
) => invoke<void>("api_mqtt_publish", { id, topic, payload, qos, retain });

export const apiMqttSubscribe = (id: string, topic: string, qos: number) =>
  invoke<void>("api_mqtt_subscribe", { id, topic, qos });

export const apiMqttUnsubscribe = (id: string, topic: string) =>
  invoke<void>("api_mqtt_unsubscribe", { id, topic });

// ---------- shared: closing any live connection ----------

/** Closes a WebSocket, Socket.IO or MQTT connection. Safe to call on an unknown id. */
export const apiStreamDisconnect = (id: string) => invoke<void>("api_stream_disconnect", { id });

// ---------- gRPC ----------

/** Lists services+methods from a `.proto` file or from server reflection. */
export const apiGrpcDescribe = (request: GrpcDescribeRequest) =>
  invoke<GrpcServiceInfo[]>("api_grpc_describe", { request });

/** Unary and server-streaming calls; streaming responses come back as a JSON array. */
export const apiGrpcCall = (id: string, request: GrpcCallRequest) =>
  invoke<GrpcResponse>("api_grpc_call", { id, request });

// ---------- misc ----------

/** Native "open file" dialog filtered to one set of extensions, for proto/cert/data pickers. */
export const apiPickFile = (extensions: string[]) =>
  invoke<string | null>("api_pick_file", { extensions });

/** Native "save file" dialog; writes `contents` and returns the chosen path. */
export const apiSaveFile = (defaultName: string, contents: string) =>
  invoke<string | null>("api_save_file", { defaultName, contents });

/**
 * The same dialog for bytes rather than text — a rasterised diagram, an image out of a response.
 *
 * `base64` is the payload alone, with no `data:` prefix: the bridge carries a string, so binary can
 * only cross it encoded, and `apiSaveFile` would write the encoding instead of the file.
 */
export const apiSaveBinaryFile = (defaultName: string, base64: string, openAfter = false) =>
  invoke<string | null>("api_save_binary_file", { defaultName, base64, openAfter });

/** Reads a text file the user picked (collection import, CSV/JSON runner data). */
export const apiReadTextFile = (path: string) => invoke<string>("api_read_text_file", { path });

/**
 * A Bruno collection folder: every `.bru` file and `bruno.json` in it, paths relative and
 * `/`-separated. `null` when `path` is not a folder — the caller reads it as a file instead.
 */
export const apiReadCollectionDir = (path: string) =>
  invoke<{ path: string; text: string }[] | null>("api_read_collection_dir", { path });

/**
 * The result of applying a batch of records, shared by the shared-collection sync.
 *
 * The whole-install backup no longer goes through here at all — it is built, sealed and applied
 * entirely in Rust (`lib/tauri/backupCommands.ts` is its thin IPC surface), because the payload it
 * carries is every credential on the machine and there is nothing for the webview to do with it.
 */
export interface ApiImportSummary {
  workspaces: number;
  collections: number;
  folders: number;
  requests: number;
  environments: number;
}

// ---------- backup destination: the user's own Google Drive ----------

export interface DriveStatus {
  /** The OAuth client secret is stored. */
  has_secret: boolean;
  /** Consent was granted and a refresh token is held. */
  connected: boolean;
}

export const gdriveStatus = () => invoke<DriveStatus>("gdrive_status");

export const gdriveSetClientSecret = (secret: string) =>
  invoke<void>("gdrive_set_client_secret", { secret });

/** Opens the browser for consent. Resolves with the account that granted it. */
export const gdriveConnect = (clientId: string) =>
  invoke<{ email: string }>("gdrive_connect", { clientId });

export const gdriveDisconnect = () => invoke<void>("gdrive_disconnect");

// ---------- shared collections on the user's own Supabase project ----------

/**
 * Collaboration is per **collection**, not per workspace. A share and the collection it publishes
 * carry the same id, which is what lets someone accept an invitation into a workspace they already
 * have instead of adopting the host's entire sidebar.
 */

export interface SupabaseCheck {
  /** The project answered — URL and anon key are right. */
  reachable: boolean;
  /** `cf_ping` exists, so the schema script has been run. */
  schema_installed: boolean;
  /** Which copy of the script the project runs (1 for one older than the version function). */
  schema_version: number;
  /** Older than this build expects — the host should run `supabase_schema.sql` again. */
  schema_outdated: boolean;
}

export interface SharedCollection {
  id: string;
  name: string;
  share_token: string;
}

/** One shared collection as this machine knows it. Never carries the share token. */
export interface SharedCollectionRow {
  collection_id: string;
  workspace_id: string;
  /** The Supabase project this share lives on. Every call about it is addressed here. */
  project_url: string;
  /** The local collection's name; empty when the collection has been deleted here. */
  name: string;
  remote_name: string;
  role: "owner" | "member";
  cursor: string;
  watermark: string;
  last_sync_at: string;
  last_error: string;
  conflicts: number;
}

export interface SyncResult {
  applied: ApiImportSummary;
  deleted: number;
  /** Records frozen this round, waiting for someone to pick a side. */
  conflicts: number;
  /** Newest server clock seen — the cursor for the next pull. */
  cursor: string;
}

/** One record frozen by a three-way merge, with both sides attached. */
export interface SyncConflict {
  collection_id: string;
  collection_name: string;
  kind: "collection" | "folder" | "request";
  id: string;
  name: string;
  remote_name: string;
  /** JSON of the incoming record — `"{}"` when the incoming change is a deletion. */
  remote_payload: string;
  /** JSON of the local record — `"{}"` when it was deleted here. */
  local_payload: string;
  remote_updated_at: string;
  local_updated_at: string;
  remote_deleted: boolean;
  local_deleted: boolean;
  detected_at: string;
}

/** The SQL the host runs once in their project's editor. Asked about one project, it also records
 *  this machine as the owner of the collections it already shares there. */
export const supabaseInstallSql = (url?: string) =>
  invoke<string>("supabase_install_sql", { url: url ?? null });

/** Stores the anon key **for one project** — a user can be on several at once. */
export const supabaseSetAnonKey = (url: string, anonKey: string) =>
  invoke<void>("supabase_set_anon_key", { url, anonKey });

export const supabaseHasKey = (url: string) => invoke<boolean>("supabase_has_key", { url });

export const supabaseShareToken = (collectionId: string) =>
  invoke<string | null>("supabase_share_token", { collectionId });

/** Is the project reachable and installed. About the project, not about any one share. */
export const supabaseCheck = (url: string) => invoke<SupabaseCheck>("supabase_check", { url });

/** The name the remote has for this share, or `null` if the token no longer resolves. */
export const supabaseProbe = (url: string, collectionId: string) =>
  invoke<string | null>("supabase_probe", { url, collectionId });

/** Every collection shared on this machine, across every workspace. */
export const apiSharedCollections = () =>
  invoke<SharedCollectionRow[]>("api_shared_collections");

/** Starts sharing one collection and returns the invitation material. */
export const supabaseShare = (
  url: string,
  collectionId: string,
  workspaceId: string,
  name: string,
) => invoke<SharedCollection>("supabase_share", { url, collectionId, workspaceId, name });

/** Keeps the remote's display name in step with a local rename. */
export const supabaseRenameShare = (url: string, collectionId: string, name: string) =>
  invoke<void>("supabase_rename_share", { url, collectionId, name });

/** Accepts an invitation, filing the collection under the workspace the user picked. */
export const supabaseJoin = (url: string, token: string, workspaceId: string) =>
  invoke<SharedCollection>("supabase_join", { url, token, workspaceId });

/** Replaces the token — everyone still holding the old one loses access. */
export const supabaseRotate = (url: string, collectionId: string) =>
  invoke<string>("supabase_rotate", { url, collectionId });

/** Stops syncing here. Local only: the remote copy is the host's to end, by rotating. */
export const supabaseLeave = (collectionId: string) =>
  invoke<void>("supabase_leave", { collectionId });

/**
 * The newest change the server holds for this share. One indexed row and no payload — this is what
 * makes a three-second poll affordable, and a full sync only follows when it has moved.
 */
export const supabaseWatermark = (url: string, collectionId: string) =>
  invoke<string>("supabase_watermark", { url, collectionId });

/** One full round for one share: push what changed here, then apply what changed elsewhere. */
export const supabaseSync = (url: string, collectionId: string) =>
  invoke<SyncResult>("supabase_sync", { url, collectionId });

export const apiSyncConflicts = (workspaceId: string) =>
  invoke<SyncConflict[]>("api_sync_conflicts", { workspaceId });

/** Settles one frozen record. */
export const apiResolveConflict = (
  collectionId: string,
  kind: string,
  id: string,
  keep: "mine" | "theirs",
) => invoke<void>("api_resolve_conflict", { collectionId, kind, id, keep });

/** The stored anon key for a project, so an invitation can be built without re-typing it. */
export const supabaseAnonKey = (url: string) =>
  invoke<string | null>("supabase_anon_key", { url });

/** Adopts a project for every share that predates per-share projects. Returns how many it filled. */
export const apiBackfillShareProjects = (url: string) =>
  invoke<number>("api_backfill_share_projects", { url });

// ---------- load test ----------

export interface LoadPlan {
  users: number;
  durationMs: number;
  rampMs: number;
}

export interface LoadPercentiles {
  min: number;
  avg: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
  max: number;
}

export interface LoadSecond {
  second: number;
  requests: number;
  failures: number;
  avgMs: number;
  p95Ms: number;
  users: number;
}

export interface LoadReport {
  elapsedMs: number;
  finished: boolean;
  stopped: boolean;
  requests: number;
  /** Transport errors plus 4xx/5xx answers. */
  failures: number;
  bytes: number;
  rps: number;
  latency: LoadPercentiles;
  statuses: [number, number][];
  errors: [string, number][];
  series: LoadSecond[];
  activeUsers: number;
}

/** «Prueba de carga»: `request` sent by `plan.users` users for `plan.durationMs`; progress arrives
 *  on `onLoadProgress` under `id`, the final report as the result. */
export const apiLoadTest = (id: string, request: HttpSendRequest, plan: LoadPlan) =>
  invoke<LoadReport>("api_load_test", { id, request, plan });

export const apiLoadStop = (id: string) => invoke<void>("api_load_stop", { id });

export const onLoadProgress = async (handler: (event: { id: string; report: LoadReport }) => void) => {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<{ id: string; report: LoadReport }>("api:load-progress", (event) => handler(event.payload));
};

// ---------- the repository's endpoints ----------

export interface RouteHit {
  method: string;
  /** Starts with `/`; parameters as `:name`. */
  path: string;
  file: string;
  line: number;
  framework: string;
}

export const apiScanRoutes = (path: string) => invoke<RouteHit[]>("api_scan_routes", { path });

// ---------- the assistant ----------

/** The API client's assistant on the `api` task's engine: `explain` → Markdown, `tests` → a
 *  `pm.test` script, `request` → a request as JSON. */
export const apiAi = (args: {
  kind: "explain" | "tests" | "request";
  payload: string;
  language: string;
  runId: string;
  workspaceId: string | null;
}) => invoke<string>("api_ai", args);
