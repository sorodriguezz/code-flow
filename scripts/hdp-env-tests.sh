#!/usr/bin/env bash
# The six tests that cannot pass inside an agent's sandbox (nested `sandbox-exec`, `ps`), in one run.
# Run it from a normal terminal, outside any sandboxed agent:
#
#   bash scripts/hdp-env-tests.sh
#
# It changes nothing: it only runs these tests of the crate. Exit code 0 means all six passed.
set -euo pipefail
cd "$(dirname "$0")/../src-tauri"
cargo test --lib -- --exact \
  ai_runs::tests::orphans_are_stopped_only_when_they_are_the_same_process \
  background::tests::a_watched_process_is_stopped_when_its_owner_is_gone_and_only_then \
  harness::verify::tests::the_ratchet_allows_old_debt_and_refuses_new \
  harness::verify::tests::the_verdict_comes_from_exit_codes \
  local_agent::tools::tests::a_destructive_command_waits_for_the_user_and_a_no_keeps_it_from_running \
  tool_gateway::tests::the_sandbox_writes_only_inside_the_repository_and_has_no_network
