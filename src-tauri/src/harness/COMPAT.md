# HDP in CodeFlow — compatibility with HDP on its own

CodeFlow's `harness` module ports HDP's engine to Rust: the quality profile, verification with
evidence, dependency admission, governed tasks with a budget, and the multi-repository system with
contracts. HDP keeps running on its own (Node) for whoever does not use CodeFlow. A repository set
up for one works with the other. This file says what is shared, what is not, and how that is
checked.

## Shared: the repository's files

| File | Kind (`apiVersion: hdp.io/v1`) | Read by | Written by CodeFlow |
|---|---|---|---|
| `.harness/quality.yaml` | `QualityProfile` | `files::parse_profile` | only when none exists (`profile::write`), from `detect_suites` |
| a task specification | `TaskSpec` (`id`, `objective`, `acceptance`, `scope.read/write/verify/allowedPaths`, `protectedPaths`, `risk`) | `files::parse_spec` | never |
| `harness.yaml` | relations, contracts, `tierMaxTokens` | `files::read_harness` | never |

An `apiVersion` or `kind` CodeFlow does not know is refused with the reason, never guessed. Unknown
keys in a profile check are refused, as HDP refuses them (`deny_unknown_fields`). Keys of
`harness.yaml` CodeFlow does not implement are left as they are.

## Shared: the MCP tools

Same names, same arguments, answers of the same shape. CodeFlow serves them from its own map server
(`codemap::mcp`), and only where HDP is on for the repository or workspace:

| Tool | Notes |
|---|---|
| `task_open` | classifies (T0–T6, R0–R5, risk), records baselines and the protected-file oracle, sets the budget from the tier |
| `task_context` | the task's contract, its rules and the code that matters, within `maxTokens` |
| `task_verify` | only on a turn that may act; verdict `PASSED`, `FAILED` or `ERROR` (HDP's exit codes 0, 9, 10) |
| `dependency_check` | `eco:name@version`; `admitted`, `rejected` or `blocked` (fails closed) |
| `docs_resolve` | README and types of the installed version; `unknown` when the version differs |

`task_delegate` is not offered: delegating in CodeFlow is starting a team.

When a repository also has a standalone `hdp` server (`.mcp.json` or `.codex/config.toml`, as
`hdp integrate` writes them) and HDP is on in CodeFlow, CodeFlow's chats turn that server off for the
turn (`tools::without_standalone`), so the agent sees one `task_verify`. The settings pane says so.

## Not shared: private state

Approvals, evidence, budgets and the ledger live in CodeFlow's database (`harness_*` tables). HDP
keeps its own under `~/.local/state/hdp`. A profile approval is bound to the file's digest, so
approving it in one does not count in the other. This is deliberate: each tool vouches only for what
a person approved in it.

## Verdict semantics

| Policy | Gate | Meaning |
|---|---|---|
| `G0-PROFILE` | G0 | an approval exists and its digest matches the file |
| `SCOPE-001` | G0 | changes stay inside the repositories and `allowedPaths` the task may write |
| `TECH-DEPS` | G0 | every dependency the change adds is admitted |
| `TEST-004` | G0 | protected files equal the oracle fixed when the task opened |
| profile checks | per check | exit code; a ratchet compares a captured number against the baseline commit |
| `mutation` | per check | boundary-operator mutants must be killed |
| `DONE-001` | G6 | each acceptance criterion is provided by an applicable check that passed |

Overall: any mandatory `failed` gives FAILED, then any mandatory `error` gives ERROR, else PASSED.
Results are listed in HDP's order: `G0-PROFILE` first, then `SCOPE-001`.

## How it is checked

`harness::conformance` runs HDP's own example (`tests/fixtures/hdp_scheduling`, copied from HDP's
`fixtures/scheduling`) in three states and requires, policy by policy, the line `hdp verify` printed
for the same state on 2026-12-03:

- as it is: PASSED, mutation 3 of 3 killed;
- its protected acceptance test edited: FAILED on `SCOPE-001` and `TEST-004`;
- one TODO more than its legacy debt allows: FAILED on `lint-debt`.

Its checks run TypeScript with Node, so the test needs Node 23 or later; without it, it says so and
passes. When HDP changes a verdict, run `hdp verify` on the fixture again and update the expected
lines.
