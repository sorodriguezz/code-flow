# HDP inside CodeFlow — what is kept compatible

CodeFlow took from HDP (Harness Development Platform) two things: the **engineering knowledge** an
agent codes by (`crate::standards`, from HDP's `packs/`) and the **verification** of a change by
the checks a person approved (`crate::harness`). Governed tasks, token budgets, dependency
admission, the system map, contracts and change sets were taken out on 2026-12-04.

## Knowledge: HDP's packs

| HDP | CodeFlow |
|---|---|
| `packs/foundations/software-engineering/skills/{clean-code,solid-design,testing,debugging}` | `standards/library/` with the same ids, in Spanish |
| `packs/languages/typescript/skills/typescript-{types,async}` + `knowledge/{type-system,node-runtime}.md` | `typescript-types`, `typescript-async` (the guide folded into its skill as «Contexto») |
| `packs/languages/java/skills/java-{concurrency,testing,transactions}` + `knowledge/*.md` | `java-concurrency`, `java-testing`, `java-transactions` (same folding) |
| skill `manifest.yaml` `context.activationMaxTokens` (≤ 800) | `every_builtin_standard_parses_and_is_short` holds each body under that |
| discovery (name + description, ~80 tokens) / activation | the chat brief and task guidance / `standards_get`, scoped to the run and content |
| `context/retrieval.ts` `repositoryMap` | `standards::structure`: where each kind of file lives, plus the placement check |
| `engineering/knowledge/constitution.md` («engineering discipline», «load only the context necessary») | `standards::CORE_RULES` |

Specialized units add optional versions and applicability metadata. The existing eval harness includes a pilot A/B/C/D corpus. Dedicated HDP analyzers and the upstream learning pipeline remain outside this integration.

## Verification: the repository's files

| File | Kind (`apiVersion: hdp.io/v1`) | Read by | Written by CodeFlow |
|---|---|---|---|
| `.harness/quality.yaml` | `QualityProfile` | `files::parse_profile` | never: CodeFlow writes its proposal into its own data (`paths::harness_profiles_dir`, one file per repository keyed by its git dir), so it reaches no commit. A repository's own file, when there is one, is read first |

The engine (`verify.rs`) keeps HDP's policy ids and gates for what remains: `G0-PROFILE`, the
profile's checks (G1–G5) with the legacy ratchet and boundary mutation. Without a task there is
no scope, protected acceptance files or acceptance criteria: those gates pass as not applicable.

## HDP on its own, beside CodeFlow

A repository prepared with `hdp integrate` has an `hdp` server in `.mcp.json` or
`.codex/config.toml`. Where standards are on in CodeFlow, CodeFlow keeps that server out of its
chat turns (`standards::tools::without_standalone`), so the agent works with one set of tools. The
settings pane says so. Approvals do not travel between the two: each is a person's act on a digest.
