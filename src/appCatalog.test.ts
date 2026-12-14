import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error — a plain .mjs script, read by the test and by `node` alike.
import { CATALOG_PATH, LOOKS, buildCatalog, renderCatalog, riskOf } from "../scripts/app-catalog.mjs";

// The catalogue a chat's model calls the app through (`app_gateway.rs`) is generated from the
// Rust source. A command added, renamed or re-documented without regenerating it would be missing
// from what the model can do — or listed with arguments it no longer takes.
describe("the app's command catalogue", () => {
  it("is up to date with the source (run `node scripts/app-catalog.mjs`)", () => {
    expect(readFileSync(CATALOG_PATH, "utf8")).toBe(renderCatalog(buildCatalog()));
  });

  it("never offers a secret or the model's own approvals", () => {
    for (const name of ["get_ado_pat", "set_ado_pat", "keyvault_get_item", "remote_get_password", "agentcli_answer", "flows_bridge_answer", "db_set_password", "supabase_anon_key", "repo_env_reveal", "api_list_cookies", "speech_set_key", "reviewer_save_server", "codi_confirm", "codi_act", "flows_share", "supabase_share", "remote_import_ppk", "remotectl_start_pairing", "remotectl_set_enabled", "db_update_connection", "db_create_connection", "design_apply_ops", "design_proposal_decide", "db_set_connection_scope", "containers_policy_save"]) {
      expect(riskOf(name), name).toBe("blocked");
    }
  });

  it("keeps a person's view of «Hilo» and the local-only switch to the person", () => {
    // `links_*` read as the person at the app, local-only books included: a model has `related`.
    for (const name of ["links_list", "links_thread_view", "links_describe", "links_search", "links_add", "links_dismiss", "links_remove", "links_locate", "links_take_open_link", "meetings_set_book_local_only"]) {
      expect(riskOf(name), name).toBe("blocked");
    }
  });

  it("never lets a model lift its own HDP hold or approve its own exception", () => {
    for (const name of ["harness_accept_incomplete", "harness_set_strict", "harness_approve_exception"]) {
      expect(riskOf(name), name).toBe("blocked");
    }
    expect(riskOf("harness_revoke_exception")).toBe("destructive");
  });

  it("lets a model read what was verified, never write it", () => {
    for (const name of ["quality_list_latest", "quality_list_findings", "quality_list_history", "quality_list_about"]) {
      expect(riskOf(name), name).toBe("read");
    }
    expect(riskOf("quality_record_api_run")).toBe("blocked");
    // The collection check keeps a verdict about requests its caller hands it: the person sees them.
    expect(riskOf("api_contract_check_collection")).toBe("destructive");
    expect(riskOf("api_contract_compare_text")).toBe("read");
  });

  it("asks before the microphone opens or a recording leaves the computer", () => {
    for (const name of ["meetings_start", "meetings_monitor", "meetings_reprocess", "meetings_switch_mic"]) {
      expect(riskOf(name), name).toBe("destructive");
    }
  });

  it("lets a turn that may not act ask what only looks", () => {
    // Listed by hand (`LOOKS`), because their names carry no verb: every one must still be a
    // command the app has, and none may be one of those kept from a model or asked about first.
    const known = new Set((buildCatalog() as { name: string }[]).map((command) => command.name));
    for (const name of LOOKS as Set<string>) {
      expect(known.has(name), `${name} is not a command`).toBe(true);
      expect(riskOf(name), name).toBe("read");
    }
    for (const name of ["notes_backlinks", "notes_graph", "tickets_links", "containers_sandbox_for_story", "pr_merge_options", "pipeline_run_detail"]) {
      expect(riskOf(name), name).toBe("read");
    }
    // What reads rows, a recording or a paused program keeps its own door.
    for (const name of ["db_table_data", "meetings_audio", "debug_scopes", "resolve_pr_link", "mcp_import_candidates"]) {
      expect(riskOf(name), name).not.toBe("read");
    }
    // A remote host's reads are reads: the host's own «Acceso de IA» is their door
    // (`app_gateway::remote_gate`), and a plan turn may look at an Azure account.
    for (const name of ["remote_paths_exist", "remote_queues", "remote_blob_properties", "remote_blob_snapshots", "azure_subscriptions"]) {
      expect(riskOf(name), name).toBe("read");
    }
    // Restoring a snapshot writes it over the blob as it is now: asked first.
    expect(riskOf("remote_blob_restore_snapshot")).toBe("destructive");
  });

  it("asks before what destroys or widens what a model may do", () => {
    for (const name of ["delete_chat_conversation", "reset_app_data", "quit_app", "set_setting", "automation_set_enabled", "containers_kube_remove", "reviewer_run", "codi_run_command", "run_test_command", "scaffold_run", "lsp_start", "debug_start_adapter", "containers_run", "db_execute", "db_apply_edits", "db_restore_run", "git_push", "write_terminal", "remote_open_session", "remote_write_text", "api_send_http", "flows_tunnel_set", "chat_send", "send_chat_message", "create_agent_task"]) {
      expect(riskOf(name), name).toBe("destructive");
    }
  });

  it("reads what only looks, whatever its area prefix", () => {
    for (const name of ["remotectl_status", "remotectl_list_devices"]) {
      expect(riskOf(name), name).toBe("read");
    }
    for (const name of ["ado_list_projects", "list_pull_requests", "get_review_run", "list_pr_comment_threads", "deps_check_alerts", "get_setting", "pr_link_checks"]) {
      expect(riskOf(name), name).toBe("read");
    }
    for (const name of ["merge_pr_link", "reviewer_run", "get_or_create_branch", "create_pull_request"]) {
      expect(riskOf(name), name).not.toBe("read");
    }
  });

  it("lets a model read a data file, and asks before DuckDB's download, a script that writes or an export", () => {
    for (const name of ["datafiles_status", "datafiles_inspect", "datafiles_find", "datafiles_describe", "datafiles_query", "datafiles_profile"]) {
      expect(riskOf(name), name).toBe("read");
    }
    for (const name of ["datafiles_install", "datafiles_uninstall", "datafiles_execute", "datafiles_export"]) {
      expect(riskOf(name), name).toBe("destructive");
    }
  });

  it("asks a person's decision instead of refusing it", () => {
    // A chat does everything; what is a person's to decide is approved call by call, not kept away.
    const asked = [
      "story_cases_decide", "story_cases_save", "story_cases_mark", "story_cases_set_file", "messaging_save_connection",
      "observe_save_source", "harness_save_standard", "harness_set_enabled", "harness_save_architecture", "docs_check_external",
      "design_export_write", "design_link_to_repo", "design_figma_import", "design_generate_image", "design_compare_built",
      "repo_env_move_to_vault", "remote_create_host", "remote_update_host", "remote_open_draft_session", "team_call_start",
      "team_call_hang_up", "collab_share", "collab_invite", "ssh_trust_host_key",
    ];
    for (const name of asked) expect(riskOf(name), name).toBe("destructive");
    // What a name's words took for a secret and is not one: whether a password is saved, never it.
    for (const name of ["db_has_password", "messaging_has_secret", "scan_staged_secrets", "repo_env_service_files", "team_call_state", "notes_read_vault"]) {
      expect(riskOf(name), name).toBe("read");
    }
    for (const name of ["repo_env_add_key", "docs_check_apply_fix", "story_cases_locate"]) expect(riskOf(name), name).toBe("write");
    // Still the person's alone: a secret's value, the doors the model is held at, a switch the
    // person set, a design past its proposal, and words put in the person's mouth during a call.
    const kept = [
      "repo_env_reveal", "remote_get_password", "remote_generate_key", "reviewer_save_server", "keyvault_get_item", "agentcli_answer",
      "meetings_set_book_local_only", "db_set_connection_scope", "containers_policy_save", "design_apply_ops", "design_save",
      "team_call_say", "team_proposal_accept", "ai_sent_last", "remotectl_start_pairing",
    ];
    for (const name of kept) expect(riskOf(name), name).toBe("blocked");
  });
});
