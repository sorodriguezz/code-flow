// The catalogue of CodeFlow's own commands a chat's model may call — `app_commands` / `app_call` on
// the map server (`src-tauri/src/app_gateway.rs`), which embeds `src-tauri/src/app_catalog.json`.
//
// Read off the source, never written by hand: every `#[tauri::command]` the IPC handler registers
// (`sharded_invoke_handler!` in `lib.rs`), with its doc's first sentence, the arguments the window
// would send (camelCase, as Tauri reads them; the ones Tauri injects — state, the app, the window —
// left out) and how risky it is, from its name:
//
// - `blocked`: it hands back or takes a secret (a token, a password, the keychain), or it is a door
//   the model is itself held at — never callable. A person's decision is not blocked: it is asked
//   (`WITH_A_YES`).
// - `unsupported`: it streams through a `Channel`, which a call from outside the window cannot carry.
// - `destructive`: it deletes, drops, resets, force-pushes… — run only after the user's yes.
// - `write`: it changes something — a turn that may act runs it; a plan turn may not.
// - `read`: it only looks.
//
// `node scripts/app-catalog.mjs` rewrites the file; `src/appCatalog.test.ts` fails when it is stale.

import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../src-tauri/src/", import.meta.url));
export const CATALOG_PATH = fileURLToPath(new URL("../src-tauri/src/app_catalog.json", import.meta.url));

/** Parameter types Tauri fills in itself. */
const INJECTED = /^(?:tauri::)?(?:State|AppHandle|Window|WebviewWindow|Webview)\b|^tauri::(?:ipc::)?(?:Request|Invoke)|^&?(?:tauri::)?(?:AppHandle|Window|WebviewWindow|Webview)\b|^(?:tauri::)?ipc::Request/;

const SECRET = /(?:secret|(?:^|_)pats?(?:_|$)|token|password|passwd|credential|keychain|keyvault|key_vault|vault|llavero|oauth|private_key|api_key|apikey|decrypt|passphrase|mfa|totp|biometric|(?:^|_)otp(?:_|$)|(?:^|_)(?:anon_)?key$|_set_key|set_.*_key|reveal(?!_in_file_manager|_folder)|cookie|repo_env_(?:reveal|service_files|add_key)|service_env_files|parse_azure_connection|connection_string)/;

/** Commands that mint, hand back or spend a shared chat's single-use invitation (the link is the
 *  token). A model holding one could let somebody into the person's session. */
const INVITATION = /^collab_(?:share|invite|join|join_preview|take_join_link|live_connection|run_share|run_accept|run_decline|run_take_seat)$/;

/** What a model must never call: the doors it is itself held at — answering its own approval,
 *  the window's replies to the app's questions, the interface it already drives through `ui_act`,
 *  the yes to a team it proposed from a turn that may not act (`team_proposal_accept`); a call with
 *  a team, which opens the microphone and ends in work — the user's to start and to hang up
 *  (`team_call_*`). */
// `chat_steer`/`chat_unsteer` (`steer.rs`): the composer handing a running turn what the user just
// wrote. Through `app_call` a model could put words in the user's mouth in a turn in flight.
// `chat_background_stop`/`chat_background_wait`: the user's own say on the processes a turn left
// running and how long to wait for them.
// `lsp_respond` (`lsp_cmd.rs`): the editor answering a language server's own request (an edit it
// asked to apply). Through `app_call` a model could answer in the editor's name (2026-12-12).
const SELF = /^(?:agentcli_|flows_bridge_|codi_act_result|codi_register|codi_ui_|mcp_trust|log_frontend_error|codi_confirm$|codi_act$|team_proposal_|team_call_|chat_steer$|chat_unsteer$|chat_background_(?:stop|wait)$|window_retire$|lsp_respond$)/;

/** The browser's own plumbing (`browser_window.rs`, `preview_server.rs`): the bar reporting its
 *  height, its tabs, the editor reporting what it shows, and `preview_file_url`, which serves **any** folder
 *  it is handed over loopback — through `app_call` a model could have it serve `~/.ssh` and read it
 *  back with `browser_read`, outside every sandbox. Models have `browser_read`/`browser_open`, which
 *  serve files of their own repository only (`browser_tools.rs`). The panel of requests and console
 *  (`browser_devlog*`) hands back headers and bodies unmasked: a model reads them through
 *  `browser_network`, which masks credentials (`browser_page::mask_for_model`). `design_capture`
 *  draws whatever HTML it is handed in the headless browser (it may load any address): the Diseño
 *  panel's own photographer, not a model's. `design_compare_built` does the same with a real
 *  address, and keeps what it measured as evidence. */
const BROWSER_PLUMBING = /^(?:browser_layout|browser_seen|browser_state|browser_go|browser_tab_new|browser_tab_select|browser_tab_close|browser_show|browser_focus_bar|browser_devtools|browser_viewport_reset|browser_devlog|browser_devlog_detail|browser_devlog_clear|preview_file_url|design_capture|design_compare_built)$/;

/** Commands that run a program or a shell line the caller names — `reviewer_run`'s prepare/build/test,
 *  `codi_run_command`, a debugger, a language server, a container, a notebook's kernel, an expression
 *  in a debuggee, a manifest applied to a cluster — or a stack, a branch environment or a Helm chart
 *  brought up (2026-11-24), or the repository's own ESLint — whose config is code (2026-12-12). Through `app_call` they run in the app's own
 *  process, outside the CLI's sandbox and its permission prompt, so a turn that may act still asks
 *  first (2026-11-18; the kernel, the debuggee and the manifest 2026-11-24). */
const EXECUTES = /^(?:reviewer_run|codi_run_command|chat_shell_run|scaffold_run|run_test_command|resolve_finding_with_ai|approve_hybrid_plan|debug_start|debug_start_adapter|lsp_start|containers_run|db_execute|db_apply_edits|db_restore_run|db_import_csv|db_backup_run|notebook_kernel_execute|debug_evaluate|eslint_lint|eslint_fix|containers_apply|containers_sandbox_create|containers_sandbox_exec|containers_market_up_job|containers_envs_create|containers_envs_clone|containers_envs_up|containers_helm_install|containers_helm_upgrade|story_cases_run)$/;

/** Commands whose effect leaves this machine or lands where the user did not look: a push, a line
 *  typed into one of the app's terminals (outside the shell policy the CLI's Bash is held to), a
 *  session or a file on a remote host, a request sent, a webhook opened to the internet. Named, not
 *  read off the name — `git_push` reads as an ordinary write (2026-11-18), and so did its variants
 *  (`git_push_branch`, `api_send_http_tracked`) until 2026-11-24. */
const OUTWARD = /^(?:git_push(?:_branch|_tag|_all_tags)?|publish_push|deps_update_apply|write_terminal|remote_open_session|remote_write_text|remote_upload_file|api_send_http(?:_tracked)?|api_mqtt_publish|reviewer_apply_rules|flows_tunnel_set|api_contract_compare_url|messaging_publish|story_cases_report_defect|flows_connector_call)$/;

/** Reads that take what they read: a queue's message is gone for everybody else once received
 *  (2026-11-24). */
const CONSUMES = /^(?:remote_queue_receive)$/;

/** Commands that start another model turn or agent run. Each is a bill and an actor of its own, so
 *  a turn does not set them off unasked (2026-11-18). */
/** «Probar» on an MCP server: it starts the command it is given, and reads a saved server's secrets
 *  out of the keychain to send to the URL it is given — a model calling it could run anything, or
 *  post a stored token wherever it liked. The user's button only. */
const PROBES_WITH_SECRETS = /^mcp_probe$/;

const SPAWNS = /^(?:chat_send|send_chat_message|create_agent_task|codi_order|codi_tell|codi_run_routine|story_cases_generate)$/;

/** What hands a model a credential in all but name — an invitation token, a pairing code, a key's
 *  passphrase — or lets it widen what it may reach: its own access to a database, the phone remote,
 *  a host it names (2026-11-18), the workspace's container security policy it is held to, or the
 *  approval of a branch's devcontainer `initializeCommand` to run on this computer (2026-11-24) — or
 *  HDP's decisions, which are the person's by design: turning it on or off, approving a quality
 *  profile, raising a task's budget, releasing what is uncertain, a change set's steps (2026-12-03) —
 *  or Design's writes that skip review: a design changes only by proposals a person accepts, and
 *  exporting or attaching writes files into a repository; a picture is drawn on the person's own
 *  API key, which a model must not spend (2026-12-03) — or whether a book of notes is local-only,
 *  which is what keeps it from cloud engines: a model that could switch it off could then read the
 *  book (2026-12-05). */
const HANDS_OVER = /^(?:meetings_set_book_local_only|harness_(?:set_enabled|write_profile|approve_profile|revoke_profile|save_standard|reset_standard|set_repo_standard|dismiss_turn_check|save_architecture|approve_architecture)|flows_share|supabase_share|remote_import_ppk|remotectl_(?!status$|list_).*|db_update_connection|db_create_connection|db_set_connection_scope|db_move_connection_to_workspace|remote_open_draft_session|remote_create_host|remote_update_host|containers_policy_save|containers_policy_reset|containers_envs_approve_init|design_(?:apply_ops|save|proposal_decide|export_write|link_to_repo|figma_set_token|figma_import|import_tokens|image_set_key|generate_image|amend_proposal))$/;

/** HDP's hold on the model (`standards::active`): strict mode, continuing with incomplete
 *  coverage and an exception to a rule are the person's decisions about the door the model is held
 *  at, recorded as theirs. Through `app_call` a turn could lift its own hold or approve its own
 *  exception in the person's name (2026-12-09). Revoking an exception tightens it and stays asked. */
const HDP_DOORS = /^harness_(?:accept_incomplete|set_strict|approve_exception)$/;

/** «Relacionado» and «Hilo» as the window reads them (`links_cmd.rs`): what a thing is tied to, as the
 *  person at the app sees it — local-only books included — and links made in that person's name.
 *  A model has `related`, which reads the same links under the rules for what leaves the computer
 *  (`links::resolve`), so through `app_call` these would be a way around it (2026-12-05). */
const PERSONS_VIEW = /^links_/;

/** «Pósits» (`postits.rs`): the person's own sticky notes, kept in the database only so they travel
 *  with the backup. Nothing a model reads, by design (2026-12-12). */
const PRIVATE_NOTES = /^postits_/;

/** Keeping a run of a check («Calidad») is done by what ran the check — the app after a scan, the
 *  API client after a collection run. A model that could write one could leave «tests passed on
 *  this commit» where nothing ran (2026-12-05). Reading them is open, like any other read.
 *  `api_contract_check_collection` keeps one too, about requests its caller hands it: the window
 *  hands the collection's as the client sends them, a model could hand any (2026-12-05). */
const EVIDENCE = /^(?:quality_record_|api_contract_check_collection$)/;

/** A story's test cases are reviewed by a person: accepting or discarding a proposal, writing or
 *  rewriting a case, saying which file is its test, and marking a manual case passed or failed —
 *  that last one is evidence kept in the person's name. A model that could call these could accept
 *  its own proposals, point a case at a test that proves something else, or leave «pasa» where
 *  nobody looked (2026-12-05). It can read the cases and their coverage, and — asking first —
 *  propose cases, run the tests and report a defect. */
const STORY_REVIEW = /^story_cases_(?:decide|save|delete|request_write|set_file|locate|mark)$/;

/** Commands that repoint a connection while keeping its stored token: a model that changed a
 *  server's address could have the app send that token wherever it said (2026-11-18). */
const REPOINTS = /^(?:reviewer_save_server|messaging_save_connection|observe_save_source)$/;

/** The memory pane's own writes: they record the user as the author, so a model calling them would
 *  write or approve memories in the user's name (2026-11-17). A model has `manage_memory`, which
 *  records it as the agent and approves only what the user asked for. */
const MEMORY_PANE = /^ai_memory_(?:create|edit|set_status|set_workspaces|confirm|settle_clash|delete)$/;

/** A turn exactly as it left the app (`ai_sent`), for the chat's «Ver lo enviado»: the text of
 *  any conversation's last turn, with the notes and memories that rode it. A model asking for
 *  another chat's would read what that chat was allowed to see and it is not — a note from a
 *  «solo local» book cited to the local engine, for one (2026-12-05). */
const SENT_TURN = /^ai_sent_last$/;

/** «Documentación»'s two steps that are a person's click: asking the web addresses the documents
 *  cite whether they answer — requests to hosts nobody approved, each one a line in somebody's
 *  server log — and writing a fix into a document. A model runs the check and reads what it found;
 *  it edits a document with its own tools, where the change is reviewed like any other. */
const DOCS_CLICK = /^docs_check_(?:external|apply_fix)$/;

/** «Archivos de datos»: what is the user's alone. Fetching DuckDB from the network or removing
 *  it, running a script that may write (`datafiles_execute` is the door behind the user's own
 *  «Permitir cambios» switch — it lifts the lock that keeps DuckDB to the files it was given),
 *  and exporting, which writes a file where a dialog says. A model reads: schema, one read-only
 *  statement and a profile, over files inside the run's repositories. */
const DATA_FILES_USER = /^datafiles_(?:install|install_cancel|uninstall|execute|export)$/;

/** **Opened to a model, asked first every time** (2026-12-06). The rule the app goes by: a chat does
 *  and knows everything, and is held back only where the person said so — a book marked local-only,
 *  a connection's switch for models, plan mode, a container policy — or where the thing is a
 *  credential. What the groups above kept for «a person's click» is not either of those: it is a
 *  decision, and the approval that shows the call and its arguments *is* the person deciding. So
 *  these win over every group above and below, and run only after a yes:
 *  DuckDB's download and removal, a script that may write and an export («Archivos de datos»); a
 *  story's cases accepted, written, deleted, pointed at a test or marked by hand; a messaging
 *  connection or an observability source saved (the address shows in what is approved); HDP's
 *  decisions — on or off, a profile, a standard, the architecture rules; the web addresses the
 *  documents cite, asked; a collection checked against a contract; a design compared with what was
 *  built, photographed, exported, attached to a repository, filled from Figma or from tokens, a
 *  picture drawn on the person's key; a value moved into the Llavero; a remote host saved or
 *  tried; a call with a team started or hung up; a chat or a run shared, an invitation minted, a
 *  session joined; a host's key scanned or trusted.
 *  Still nobody's but the person's: a secret's value (tokens, passwords, the vault, cookies), the
 *  model's own approvals and replies, the local-only switch and a connection's scope, a design
 *  changed past its proposal, a run of a check written where nothing ran (`quality_record_*`), and
 *  what has a model's own door (`links_*` → `related`, the memory pane → `manage_memory`, the
 *  browser's plumbing → `browser_*`). */
const WITH_A_YES = /^(?:datafiles_(?:install|uninstall|execute|export)|story_cases_(?:decide|save|delete|request_write|set_file|mark)|messaging_save_connection|observe_save_source|harness_(?:set_enabled|write_profile|approve_profile|revoke_profile|save_standard|reset_standard|set_repo_standard|dismiss_turn_check|save_architecture|approve_architecture)|docs_check_external|api_contract_check_collection|design_(?:compare_built|capture|export_write|link_to_repo|figma_import|import_tokens|generate_image)|repo_env_move_to_vault|remote_(?:create_host|update_host|open_draft_session|blob_restore_snapshot)|team_call_(?:start|hang_up)|collab_(?:share|invite|run_share|join)|ssh_(?:scan|trust)_host_key)$/;

/** Opened the same day, with no question: what the words of a name took for a secret and is not
 *  one — whether a password is saved (never the password), the masked hits of the secret scan, the
 *  names and counts of a service's env files, a folder of notes to import (`vault` is Obsidian's
 *  word), a call's state and voices, tokens read from a repository for review — and small writes a
 *  chat makes anyway: `KEY=` appended to an example file, a fix written into a document, the test
 *  files of a story's cases found, a review's fixes added to a proposal a person still decides. */
const OPENED = new Map([
  ...`db_has_password messaging_has_secret observe_has_secret supabase_has_key design_figma_token_status keyvault_status
      scan_staged_secrets repo_env_service_files notes_read_vault team_call_state team_call_voices team_call_pool
      design_extract_tokens design_read_token_files`.split(/\s+/).map((name) => [name, "read"]),
  ...`repo_env_add_key docs_check_apply_fix story_cases_locate design_amend_proposal datafiles_install_cancel
      meetings_reveal_recordings clipboard_history_copy clipboard_history_pin`.split(/\s+/).map((name) => [name, "write"]),
]);

/** Opens the microphone, or sends a recording off the computer: a person is asked first, every
 *  time. `meetings_start` records the room; `meetings_monitor` opens the microphone for its meters;
 *  `meetings_reprocess` can hand a stored recording to the cloud service (2026-12-05);
 *  `meetings_switch_mic` opens another microphone for the meeting being recorded (2026-12-06). */
const LISTENS = /^meetings_(?:start|monitor|reprocess|switch_mic)$/;

/** Commands that only look, whose names do not say so: the words of `pr_merge_options` or
 *  `notes_graph` name a thing, not a verb, and the fallback takes that for a change — so a turn that
 *  may not act (plan mode, a read-only chat) could not ask them. Each was read before it was listed:
 *  it returns what it finds and writes nothing. Left out on purpose: what reads a database's rows, a
 *  meeting's audio or a debugger's variables (their own doors decide), and `resolve_pr_link`, which
 *  files the link it resolves (2026-12-05). A remote host's reads are in: each host has its own
 *  door now — its «Acceso de IA», read by `app_gateway::remote_gate` (2026-12-14). */
export const LOOKS = new Set(`
  api_contract_compare_text chat_context_resets pr_approval_account pr_link_comment_threads pr_link_decision pr_link_pull_request
  pr_merge_options chain_review_info tool_setup_status third_party_notices architecture_cloud_contexts backup_list_at_destination
  backup_repository_sizes chat_context_window chat_model_reads_images chat_effort_support chat_model_effort_support
  chat_inflight_turns chat_provider_commands chat_provider_skills chat_turn_checkpoints ai_checkpoint_changed_paths
  ci_actionlint fetch_pipeline_job_log pipeline_launch_context pipeline_run_detail pipeline_availability
  default_pipeline_template provider_caps claude_chat_plugins codemap_graph codemap_key_symbols collab_share_preview
  containers_hardening containers_reach containers_kube_accounts containers_kube_clouds containers_kube_origins
  containers_kube_tools containers_local_clusters containers_local_tools containers_sandbox_sources containers_sandbox_for_story
  db_backup_check deps_reports deps_update_plan design_export_preview design_repo_files diagrams_archify_suggestions
  desktop_permissions dictation_mic_permission flows_connectors flows_trigger_status flows_chat_assistants
  get_commit_file_diff format_patch rebase_plan knowledge_vector_spaces knowledge_vectorizing learning_run_log
  local_exec_state notes_backlinks notes_graph npm_package_sizes reviewer_rule services_listening_ports
  speech_spoken_form ado_wiki_pages_content terminal_foreground terminal_path_kinds tickets_links agent_cli_effort_support
  preview_story_board_update publish_targets meetings_for_note meetings_notes_with meetings_recipes
  harness_propose_architecture datafiles_profile
  collab_sessions design_flow_edges hybrid_triage tickets_states tickets_branch_name learning_serving
  remote_queues remote_queue_depths remote_blob_properties remote_blob_snapshots remote_host_holds remote_paths_exist
  remote_askpass_supported remote_pageant_pipe remote_discover_azure
  azure_found azure_subscriptions azure_groups azure_workspaces azure_activity
`.split(/\s+/).filter(Boolean));

/** Changes to what a model is allowed to do, or to the app itself: run only after the user's yes. */
const GUARDED = new Set(["setting", "settings", "config", "configure", "trust", "permission", "permissions", "access", "policy", "allow", "automation", "mcp", "autostart", "updater", "update_app", "quit", "relaunch", "restart_app"]);

const DESTRUCTIVE = new Set([
  "delete", "remove", "rm", "drop", "purge", "wipe", "destroy", "reset", "erase", "truncate", "prune", "kill", "abandon", "revoke",
  "uninstall", "force", "discard", "clear", "forget", "evict", "nuke", "factory", "quit", "exit", "shutdown", "relaunch", "rollback",
  "revert", "squash", "rebase", "hard", "overwrite", "empty",
]);

const WRITE = new Set([
  "create", "new", "set", "save", "update", "upsert", "add", "write", "put", "post", "run", "start", "stop", "restart", "send", "push",
  "commit", "apply", "install", "import", "export", "open", "close", "move", "rename", "merge", "complete", "approve", "reply", "edit",
  "toggle", "enable", "disable", "sync", "upload", "download", "clone", "pull", "fetch", "checkout", "switch", "stage", "unstage",
  "stash", "tag", "cherry", "pick", "vote", "link", "unlink", "assign", "transition", "schedule", "trigger", "rerun", "retry", "cancel",
  "connect", "disconnect", "mount", "unmount", "attach", "detach", "spawn", "launch", "exec", "execute", "invoke", "record", "mark",
  "pin", "unpin", "archive", "restore", "duplicate", "copy", "paste", "insert", "generate", "build", "compile", "format", "fix",
  "refactor", "register", "claim", "release", "lock", "unlock", "grant", "share", "publish", "deploy", "scale", "rotate", "regenerate",
  "resize", "focus", "minimize", "maximize", "navigate", "emit", "notify", "ask", "answer", "accept", "reject", "dismiss", "snooze",
  "reopen", "submit", "train", "learn", "index", "reindex", "refresh", "reload", "warm", "prepare", "init", "setup", "seed", "migrate",
  "backup", "bump", "sort", "reorder", "nudge", "touch", "keep", "bind", "unbind", "watch", "unwatch", "track", "play", "pause",
  "resume", "speak", "dictate", "transcribe", "summarize", "ingest", "crawl", "harvest", "abort", "use", "extra", "upgrade", "reveal",
  "comment", "resolve", "review", "act", "decision", "drag", "drop_files", "split", "join", "join_meeting", "dock", "undock", "hold",
  "unhold", "pair", "unpair", "invite", "kick", "subscribe", "unsubscribe", "flag", "unflag", "rate", "label", "group", "ungroup",
  "save_as", "persist", "store", "cache", "stamp", "patch", "replace", "restore_backup", "verify_and_save", "test",
]);

const READ = new Set([
  "get", "list", "read", "load", "search", "find", "describe", "query", "count", "check", "detect", "preview", "peek", "probe",
  "inspect", "stat", "stats", "status", "show", "view", "lookup", "which", "whoami", "diff", "log", "logs", "blame", "explain", "is",
  "has", "can", "current", "known", "recent", "suggest", "validate", "verify", "parse", "measure", "estimate", "ping", "health", "info",
  "metrics", "usage", "history", "outline", "map", "tree", "catalog", "version", "about", "checks", "threads", "options", "detail",
  "details", "summary", "report", "rows", "projects", "repos", "items", "entries", "names", "exists", "overview", "topology", "events",
  "top", "pods", "resources", "last", "latest", "active", "authenticated", "user", "whoami", "disk", "used", "pending", "open_count", "schema", "tables", "columns", "runs", "jobs", "results", "findings", "issues", "vulnerabilities",
  "audit", "analyze", "analysis", "scan", "lint", "plan", "dry", "shapes",
]);

/** The words that can only mean a change, whatever word comes first. */
const STRONG = new Set([
  "create", "set", "save", "update", "upsert", "add", "write", "put", "post", "send", "push", "commit", "apply", "install", "import",
  "merge", "complete", "approve", "start", "stop", "restart", "execute", "exec", "invoke", "upload", "publish", "deploy", "move",
  "rename", "insert", "replace", "patch", "submit", "reply", "vote", "assign", "transition", "trigger", "rerun", "retry", "cancel",
  "or",
]);

/** Nouns that read as verbs: `list_pull_requests` is not a pull, `get_work_items` not work. */
const NOUNS = [
  [/pull_requests?/g, "pr"],
  [/work_items?/g, "item"],
  [/pr_links?/g, "prlink"],
  [/(?:^|_)set_up(?=_|$)/g, "_setup"],
];

/** How risky a command is, from the words of its name — the area prefix (`ado_`, `db_`) says nothing. */
export function riskOf(name) {
  if (WITH_A_YES.test(name)) return "destructive";
  if (OPENED.has(name)) return OPENED.get(name);
  if (SECRET.test(name) || SELF.test(name) || BROWSER_PLUMBING.test(name) || INVITATION.test(name) || MEMORY_PANE.test(name) || REPOINTS.test(name) || HANDS_OVER.test(name) || PERSONS_VIEW.test(name) || PRIVATE_NOTES.test(name) || EVIDENCE.test(name) || STORY_REVIEW.test(name) || SENT_TURN.test(name) || DOCS_CLICK.test(name) || DATA_FILES_USER.test(name) || HDP_DOORS.test(name) || PROBES_WITH_SECRETS.test(name)) return "blocked";
  if (EXECUTES.test(name) || OUTWARD.test(name) || SPAWNS.test(name) || CONSUMES.test(name) || LISTENS.test(name)) return "destructive";
  if (LOOKS.has(name)) return "read";
  let plain = name;
  for (const [noun, word] of NOUNS) plain = plain.replace(noun, word);
  const words = plain.split("_").filter(Boolean);
  // A name that starts by looking (`list_review_runs`, `get_pr_link_checks`) looks, unless a word
  // that can only be a change follows (`get_or_create_…`, `list_and_delete_…`).
  const first = words.find((w) => READ.has(w) || WRITE.has(w) || DESTRUCTIVE.has(w));
  const strong = words.some((w) => STRONG.has(w) || DESTRUCTIVE.has(w));
  const changes = first !== undefined && READ.has(first) && !WRITE.has(first) && !strong ? false : words.some((w) => WRITE.has(w) || DESTRUCTIVE.has(w));
  // Reading what a model may do is reading; changing it is the user's call.
  if (words.some((w) => GUARDED.has(w)) && (changes || !words.some((w) => READ.has(w)))) return "destructive";
  if (words.some((w) => DESTRUCTIVE.has(w))) return "destructive";
  if (changes) return "write";
  if (words.some((w) => READ.has(w))) return "read";
  // Nothing in the name says it only looks: treated as changing something.
  return "write";
}

function rustFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir).sort()) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...rustFiles(path));
    else if (entry.endsWith(".rs")) out.push(path);
  }
  return out;
}

/** Splits at top-level commas: nothing inside `<>`, `()` or `[]`. */
function splitTop(text) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const c of text) {
    if ("<([{".includes(c)) depth++;
    if (">)]}".includes(c)) depth--;
    if (c === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else current += c;
  }
  if (current.trim()) parts.push(current);
  return parts.map((p) => p.trim()).filter(Boolean);
}

const camel = (snake) => snake.replace(/^_+/, "").replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());

/** The registered command names, from the shards of `sharded_invoke_handler!`. */
export function registeredNames(libRs) {
  const start = libRs.indexOf("\nsharded_invoke_handler! {");
  if (start < 0) throw new Error("sharded_invoke_handler! not found in lib.rs");
  const end = libRs.indexOf("\n}", start);
  const body = libRs.slice(start, end);
  const names = new Set();
  for (const match of body.matchAll(/([A-Za-z_][A-Za-z0-9_]*(?:::[A-Za-z_][A-Za-z0-9_]*)+)\s*,?/g)) {
    names.add(match[1].split("::").pop());
  }
  return names;
}

/** Every command in the source, as the catalogue lists it. */
export function buildCatalog() {
  const registered = registeredNames(readFileSync(join(SRC, "lib.rs"), "utf8"));
  const commands = [];
  for (const file of rustFiles(SRC)) {
    const text = readFileSync(file, "utf8");
    if (!text.includes("#[tauri::command")) continue;
    const lines = text.split("\n");
    const area = relative(SRC, file)
      .split(sep)
      .join("/")
      .replace(/\.rs$/, "")
      .replace(/^commands\//, "")
      .replace(/_cmd$/, "")
      .replace(/\/mod$/, "");
    for (let i = 0; i < lines.length; i++) {
      const attr = lines[i].trim();
      if (!attr.startsWith("#[tauri::command")) continue;
      const snake = /rename_all\s*=\s*"snake_case"/.test(attr);
      // The doc above it (other attributes may sit between).
      const doc = [];
      for (let j = i - 1; j >= 0; j--) {
        const line = lines[j].trim();
        if (line.startsWith("///")) doc.unshift(line.replace(/^\/\/\/\s?/, ""));
        else if (line.startsWith("#[")) continue;
        else break;
      }
      // The signature: from `fn` to the parenthesis that closes its parameters.
      let k = i + 1;
      while (k < lines.length && lines[k].trim().startsWith("#[")) k++;
      let signature = "";
      for (; k < lines.length && k < i + 80; k++) {
        signature += lines[k] + "\n";
        if (/\)\s*(?:->[^{]*)?\{\s*$|\)\s*(?:->.*)?where\b/.test(lines[k]) || /\)\s*->[^{]*\{/.test(lines[k]) || /\)\s*\{/.test(lines[k])) break;
      }
      const head = signature.match(/fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^(]*>)?\s*\(/);
      if (!head) continue;
      const name = head[1];
      if (!registered.has(name)) continue;
      const open = signature.indexOf("(", head.index + head[0].length - 1);
      let depth = 0;
      let close = open;
      for (; close < signature.length; close++) {
        if (signature[close] === "(") depth++;
        if (signature[close] === ")") {
          depth--;
          if (depth === 0) break;
        }
      }
      const params = splitTop(signature.slice(open + 1, close).replace(/\/\/[^\n]*/g, ""));
      const returns = (signature.slice(close + 1).match(/->\s*([^{]*?)\s*(?:where\b|\{|$)/) ?? [])[1]?.trim() ?? "()";
      const args = [];
      let unsupported = false;
      for (const param of params) {
        const colon = param.indexOf(":");
        if (colon < 0) continue;
        const raw = param.slice(0, colon).trim().replace(/^mut\s+/, "");
        const type = param.slice(colon + 1).trim().replace(/\s+/g, " ");
        if (INJECTED.test(type)) continue;
        if (/\bChannel\s*</.test(type)) unsupported = true;
        args.push({ name: snake ? raw.replace(/^_+/, "") : camel(raw), type, optional: /^Option\s*</.test(type) });
      }
      const sentence = doc.join(" ").replace(/\s+/g, " ").trim();
      const summary = (sentence.match(/^(.*?[.!?])(?:\s|$)/) ?? [null, sentence])[1].slice(0, 200);
      const risk = unsupported ? "unsupported" : riskOf(name);
      commands.push({ name, area, risk, args, returns, doc: summary });
    }
  }
  commands.sort((a, b) => a.area.localeCompare(b.area) || a.name.localeCompare(b.name));
  // One entry per name: a name defined twice under `cfg`s is one command.
  const seen = new Set();
  return commands.filter((c) => (seen.has(c.name) ? false : (seen.add(c.name), true)));
}

export function renderCatalog(commands) {
  return JSON.stringify(commands, null, 0).replace(/\},\{/g, "},\n{") + "\n";
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const commands = buildCatalog();
  writeFileSync(CATALOG_PATH, renderCatalog(commands));
  const by = (risk) => commands.filter((c) => c.risk === risk).length;
  console.log(`${commands.length} commands: ${by("read")} read, ${by("write")} write, ${by("destructive")} destructive, ${by("blocked")} blocked, ${by("unsupported")} unsupported`);
}
