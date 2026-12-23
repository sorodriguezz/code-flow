use rusqlite::{params, Connection, OptionalExtension};

pub fn run(conn: &Connection) -> rusqlite::Result<()> {
    // Must run *before* the schema batch: it moves the pre-workspace `api_*` tables aside so the
    // batch below recreates them in their current shape, and `migrate_api_tables_finish` then
    // copies the old rows across. See that pair's doc comments.
    migrate_api_tables_begin(conn)?;
    // Also before the batch, and for a related reason: the batch's `CREATE TABLE IF NOT EXISTS
    // notes` is a no-op on a database that already has the table under its old column names, so
    // the `book_id` index a few lines later fails on a column that was never renamed. See the
    // function.
    migrate_note_folders_to_books(conn)?;

    conn.execute_batch(
        r#"
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS workspaces (
            id          TEXT PRIMARY KEY,
            name        TEXT NOT NULL,
            icon        TEXT NOT NULL DEFAULT 'folder',
            color       TEXT NOT NULL DEFAULT '#6366f1',
            sort_order  INTEGER NOT NULL DEFAULT 0,
            created_at  TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS projects (
            id          TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            name        TEXT NOT NULL,
            local_path  TEXT NOT NULL,
            remote_url  TEXT,
            color       TEXT NOT NULL DEFAULT '#6366f1',
            icon        TEXT NOT NULL DEFAULT 'git-branch',
            ado_org      TEXT,
            ado_project  TEXT,
            ado_repo_id  TEXT,
            github_owner TEXT,
            github_repo  TEXT,
            github_host  TEXT,
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL
        );

        -- Review context is scoped per WORKSPACE (see migrate_review_contexts_to_workspace
        -- below for the project_id -> workspace_id column migration for pre-existing rows).
        CREATE TABLE IF NOT EXISTS review_contexts (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            content      TEXT NOT NULL DEFAULT '',
            enabled      INTEGER NOT NULL DEFAULT 1,
            created_at   TEXT NOT NULL
        );

        -- Per-workspace, provider-independent prompt overrides keyed by `kind`
        -- (`review_standard` = the PR review methodology, `pr_description` = the PR-description
        -- generator). One row per (workspace, kind), seeded with the built-in default on creation
        -- and backfilled for pre-existing workspaces (see backfill_workspace_prompts). Empty
        -- content means "use the built-in default", so resetting is just a blank save. These are
        -- deliberately NOT per-provider — the same text applies to whatever engine a task routes to.
        -- A workspace that commits as somebody else.
        --
        -- One row per workspace, and only when there is an override: **no row means inherit**, the
        -- same convention `workspace_prompts` uses for an empty `content`. There is deliberately no
        -- 'global' row and no `scope` column, because the global row already exists and it is
        -- ~/.gitconfig — a second one stored here would be a second answer to the same question,
        -- free to disagree with the first.
        --
        -- This table is the *declared intent*, not the thing git reads. What git reads is each
        -- repository's own .git/config, which `apply_workspace_identity` keeps in step: the intent
        -- lives here so a repository added to the workspace tomorrow can be brought into line
        -- without asking, and so the settings screen can show every workspace's identity without
        -- opening N repositories to find out.
        CREATE TABLE IF NOT EXISTS workspace_git_identity (
            workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            email        TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS workspace_prompts (
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            kind         TEXT NOT NULL,
            content      TEXT NOT NULL DEFAULT '',
            updated_at   TEXT NOT NULL,
            PRIMARY KEY (workspace_id, kind)
        );

        -- The PR review engine's numbers, per workspace: what each depth level costs (confidence
        -- threshold, reportable severities, active lenses, parallelism), which severities fail the
        -- Quality Gate, which paths are in scope, and the context budgets.
        --
        -- Deliberately NOT in `workspace_prompts`, even though it is edited on the same screen: this
        -- is a policy the code enforces and freezes into every saved review, while a prompt is text
        -- handed to a model. Storing one JSON document rather than a column per knob is what lets a
        -- new setting ship without a migration, and `ReviewEngineConfig` deserializes every field
        -- with a default so a row written by an older build stays readable.
        CREATE TABLE IF NOT EXISTS review_engine_config (
            workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
            config       TEXT NOT NULL DEFAULT '{}',
            updated_at   TEXT NOT NULL
        );

        -- Durable memory of every completed PR review — one row per run, kept in the DB (not on
        -- disk) so it moves/backs up with codeflow.db. Holds the rendered review, the exact diff
        -- reviewed, run metadata and the parsed findings (JSON), which is what a re-review reads
        -- back to reconcile new/still-present/resolved. Timestamped rows, never overwritten, so the
        -- code a finding referred to stays recoverable even after the branch is gone.
        -- `project_id` is NULL for a review reached by link with no local clone; `repo_key` (see
        -- `allow_repo_only_review_runs`) is what every run is read back by.
        CREATE TABLE IF NOT EXISTS review_runs (
            id           TEXT PRIMARY KEY,
            project_id   TEXT REFERENCES projects(id) ON DELETE CASCADE,
            workspace_id TEXT NOT NULL,
            repo_key     TEXT NOT NULL DEFAULT '',
            pr_id        INTEGER NOT NULL,
            iter         INTEGER NOT NULL,
            level        TEXT NOT NULL,
            meta         TEXT NOT NULL DEFAULT '{}',
            review_md    TEXT NOT NULL,
            diff         TEXT NOT NULL DEFAULT '',
            findings     TEXT NOT NULL DEFAULT '[]',
            created_at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_review_runs_pr ON review_runs (project_id, pr_id, created_at);

        -- Skills installed via `npx skills add`, scoped per workspace; synced into whichever
        -- project is actually being reviewed at review time (Claude Code only discovers
        -- skills from a project's own .claude/skills, there's no cross-directory flag for it).
        CREATE TABLE IF NOT EXISTS workspace_skills (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            skill_name   TEXT NOT NULL,
            source_repo  TEXT NOT NULL,
            enabled      INTEGER NOT NULL DEFAULT 1,
            installed_at TEXT NOT NULL
        );

        -- User-defined SDD/Harness agents (roles) per workspace — name + role + model + prompt.
        -- Deliberately empty by default (no preset roster); the user creates their own.
        CREATE TABLE IF NOT EXISTS workspace_agents (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            role         TEXT NOT NULL DEFAULT '',
            provider     TEXT NOT NULL DEFAULT '',
            model        TEXT NOT NULL DEFAULT '',
            prompt       TEXT NOT NULL DEFAULT '',
            enabled      INTEGER NOT NULL DEFAULT 1,
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL
        );

        -- A folder for agent work — "Migración API", "Refactor auth". Purely an organising device: it
        -- holds tasks and chains, it runs nothing, and it is deliberately NOT a repository (`projects`),
        -- which is where a turn's working copy comes from. One task can belong to at most one of these.
        --
        -- Membership is recorded on the child as a plain id with no foreign key, the same convention
        -- `agent_tasks.agent_id` uses: deleting a folder must leave the work standing, so the delete
        -- clears the pointer instead of cascading.
        CREATE TABLE IF NOT EXISTS agent_projects (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            description  TEXT NOT NULL DEFAULT '',
            color        TEXT NOT NULL DEFAULT '#6366f1',
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_agent_projects_workspace
            ON agent_projects(workspace_id, sort_order);

        -- The agent console's terminal bench: shells the user opened by hand to drive whatever CLI
        -- they like, kept beside the agents rather than inside a repository.
        --
        -- Workspace-scoped and *not* project-scoped, unlike the terminal dock in the repository
        -- views. That dock belongs to a working copy — its cwd is the repo and it closes with it.
        -- These belong to the workspace the way the agent roster does: the CLI you are logging into
        -- or the long build you are watching is not a fact about which repository is selected, and
        -- clicking a different one must not take it away.
        --
        -- `transcript` is the reason this table exists at all. A pty cannot outlive the process that
        -- opened it, so "don't lose my work" cannot mean keeping the shell alive across a restart —
        -- it means keeping what the shell *said*. The bytes are appended as they are printed (see
        -- `terminal::Transcript`, which caps them), so reopening the bench replays the scrollback
        -- with a fresh shell under it. `cwd` and `profile_id` are what make that shell the same
        -- shell in the same place rather than a new one somewhere else.
        --
        -- Deliberately absent from `backup::snapshot::TABLES`; see `NEVER_BACKED_UP` there.
        CREATE TABLE IF NOT EXISTS workspace_terminals (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            -- Which bench tab this shell is a pane of. See `workspace_bench_tabs`.
            tab_id       TEXT NOT NULL DEFAULT '',
            title        TEXT NOT NULL,
            cwd          TEXT NOT NULL DEFAULT '',
            -- Empty means "whatever the configured default profile resolves to", which is not the
            -- same as a fixed shell: a user who changes their default gets it here too.
            profile_id   TEXT NOT NULL DEFAULT '',
            transcript   TEXT NOT NULL DEFAULT '',
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_workspace_terminals_workspace
            ON workspace_terminals(workspace_id, sort_order);

        -- One tab of the bench, and the arrangement of shells inside it.
        --
        -- Tabs and panes both, the way every terminal emulator that has one does it, and for the
        -- reason those all arrived at: a tiling view alone does not scale. Six shells tiled are six
        -- unreadable slivers and the only way out is closing one. Tabs give the set somewhere to
        -- live that costs no screen, and panes give the two or three you are actually watching
        -- right now — the build and the server it is restarting — the room to be watched together.
        --
        -- `layout` is a JSON binary tree over the ids of this tab's terminals:
        --
        --     {"kind":"leaf","id":"<workspace_terminals.id>"}
        --     {"kind":"split","dir":"row"|"col","ratio":0.5,"a":{…},"b":{…}}
        --
        -- A tree rather than the list-of-groups the repository dock uses, because a list cannot say
        -- what the user is asking for: one shell down the left with two stacked beside it is two
        -- levels of nesting, and one level of grouping can only ever draw a single row or column.
        --
        -- Stored as text and parsed on the frontend, which is the only place it means anything —
        -- the backend never walks it, it only keeps it. A layout that fails to parse, or that names
        -- a terminal that has since been deleted, is repaired on load rather than refused: see
        -- `lib/bench/layout.ts`.
        --
        -- Also absent from `backup::snapshot::TABLES`, for the same reason its terminals are.
        CREATE TABLE IF NOT EXISTS workspace_bench_tabs (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            title        TEXT NOT NULL DEFAULT '',
            layout       TEXT NOT NULL DEFAULT '',
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_workspace_bench_tabs_workspace
            ON workspace_bench_tabs(workspace_id, sort_order);

        -- One agent task: a goal handed to a roster agent (`workspace_agents`) and worked on
        -- against one repository of this workspace.
        --
        -- Scoped to the workspace because the roster is — but it also names the project it runs
        -- in, because every agentic backend command resolves its working directory from
        -- `projects.local_path`, so a task with no repository could never actually run.
        --
        -- The task carries no transcript of its own: its turns are ordinary `activity_log` rows
        -- sharing `conversation_id`, exactly like a chat, so reopening a task replays the same
        -- rows — and the same stored traces — the AI panel would show. What lives here is only
        -- what `activity_log` cannot say: which agent was picked, and how the task as a whole is
        -- doing.
        --
        -- `provider` and `prompt` are *copied* off the agent at creation rather than read back
        -- through `agent_id`: an agent edited or deleted next week must not silently rewrite what
        -- a task already ran as. `model` is the one field a later turn may change, which is why it
        -- reads as "what the next turn will use" rather than as a frozen record.
        CREATE TABLE IF NOT EXISTS agent_tasks (
            id              TEXT PRIMARY KEY,
            workspace_id    TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            -- The roster row this came from, or '' once that agent has been deleted.
            agent_id        TEXT NOT NULL DEFAULT '',
            -- Snapshot of the agent's name, so a deleted agent still reads as itself here.
            agent_name      TEXT NOT NULL DEFAULT '',
            provider        TEXT NOT NULL DEFAULT '',
            model           TEXT NOT NULL DEFAULT '',
            prompt          TEXT NOT NULL DEFAULT '',
            -- The goal as first written, and the name shown in the list (the goal's first line
            -- until the user renames it).
            goal            TEXT NOT NULL DEFAULT '',
            title           TEXT NOT NULL DEFAULT '',
            -- The `agent_projects` folder this is filed under, or '' when it is filed nowhere.
            agent_project_id TEXT NOT NULL DEFAULT '',
            -- The race this task was started as part of, or '' for a task started on its own. Every
            -- task of one race carries the same id: same goal, same repository, one worktree each,
            -- so their results can be read side by side. See `add_batch_to_agent_tasks`.
            batch_id        TEXT NOT NULL DEFAULT '',
            -- Whether the list keeps it in its pinned section, wherever else it lives.
            pinned          INTEGER NOT NULL DEFAULT 0,
            -- The app's own conversation id; `activity_log.session_id` for every turn of this task.
            conversation_id TEXT NOT NULL,
            -- 'draft' | 'running' | 'idle' | 'done' | 'error' | 'cancelled'. `running` is only
            -- meaningful within the session that set it; a row still saying so at startup is one
            -- whose app was killed mid-turn, and the store demotes it on load.
            status          TEXT NOT NULL DEFAULT 'draft',
            turns           INTEGER NOT NULL DEFAULT 0,
            last_error      TEXT NOT NULL DEFAULT '',
            created_at      TEXT NOT NULL,
            updated_at      TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_agent_tasks_workspace
            ON agent_tasks(workspace_id, updated_at DESC);

        -- One chain: an ordered plan of agent steps worked through against ONE repository.
        --
        -- Deliberately no `workspace_id`, unlike `agent_tasks` above. Moving a repository between
        -- workspaces rewrites only `projects.workspace_id`, so a copy kept here would go stale and
        -- the chain would vanish from its workspace's list while still owning live tasks. The
        -- listing joins `projects` instead, and each step's task takes the workspace id read live
        -- off that row at the moment it is created.
        --
        -- `status` is the scheduler's entire state. Only the claim/complete pair and the four
        -- explicit user commands write it; nothing in the task layer touches it.
        CREATE TABLE IF NOT EXISTS agent_chains (
            id           TEXT PRIMARY KEY,
            project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            title        TEXT NOT NULL DEFAULT '',
            goal         TEXT NOT NULL DEFAULT '',
            -- The `agent_projects` folder this is filed under, or '' when it is filed nowhere.
            agent_project_id TEXT NOT NULL DEFAULT '',
            -- Whether the list keeps it in its pinned section, wherever else it lives.
            pinned       INTEGER NOT NULL DEFAULT 0,
            -- 'queued' | 'running' | 'gated' | 'paused' | 'failed' | 'done' | 'aborted'
            status       TEXT NOT NULL DEFAULT 'paused',
            current_step INTEGER NOT NULL DEFAULT 0,
            step_count   INTEGER NOT NULL DEFAULT 0,
            -- Why it is not moving, in the chain's own words: a translation key
            -- (`chain.interrupted`, `chain.repoBusy`, …) or a raw engine error.
            last_reason  TEXT NOT NULL DEFAULT '',
            -- How many step runs this plan has dispatched, ever.
            --
            -- `step_count` stopped being the bound the day a step could send the plan backwards:
            -- a three-step plan whose reviewer loops to the implementer runs more than three
            -- times, by design. This is what actually bounds it (`MAX_CHAIN_DISPATCHES`), and it
            -- is a counter rather than a computed value because the thing that must not be
            -- exceeded is *work started*, which no amount of reading the steps back can recover
            -- once a row has been overwritten by a second visit.
            dispatches   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_agent_chains_project
            ON agent_chains(project_id, updated_at DESC);

        -- One step of a chain.
        --
        -- `agent_id`/`agent_name`/`provider`/`model`/`prompt` are snapshotted off the roster for
        -- EVERY step when the chain is created — not at dispatch — for the same reason
        -- `agent_tasks` snapshots them: an agent edited or deleted next week must not silently
        -- rewrite what a chain paused for a week is about to run as.
        --
        -- `task_id` carries no foreign key, the same convention as `agent_tasks.agent_id`: the
        -- step has to outlive its task in order to be able to say the task is gone, and a CASCADE
        -- here would silently shorten the plan when a user deletes one step's task.
        --
        -- `output_text` is a COPY of the answer, not a pointer into `activity_log`. Deleting a
        -- task deletes its conversation, and a gate can hold a chain for days — reading the
        -- handoff back at dispatch time would break in both cases.
        --
        -- `log_count_at_dispatch` is `COUNT(*)` of the task's `activity_log` rows at the instant of
        -- dispatch. After a crash it is the only way to point at the row *this* run wrote rather
        -- than at whatever is newest: a retry after an error would otherwise harvest the previous
        -- attempt's error text and hand it forward as if it were the plan.
        CREATE TABLE IF NOT EXISTS agent_chain_steps (
            id            TEXT PRIMARY KEY,
            chain_id      TEXT NOT NULL REFERENCES agent_chains(id) ON DELETE CASCADE,
            step_index    INTEGER NOT NULL,
            agent_id      TEXT NOT NULL DEFAULT '',
            agent_name    TEXT NOT NULL DEFAULT '',
            provider      TEXT NOT NULL DEFAULT '',
            model         TEXT NOT NULL DEFAULT '',
            prompt        TEXT NOT NULL DEFAULT '',
            instruction   TEXT NOT NULL DEFAULT '',
            -- The plan's declared review point. Never cleared: `gate_cleared` records the approval
            -- separately, so a retried step re-gates and the plan can still be read as authored.
            gate          INTEGER NOT NULL DEFAULT 0,
            gate_cleared  INTEGER NOT NULL DEFAULT 0,
            -- Frozen when the chain parks at this step's gate, and sent verbatim. Editing the
            -- handoff writes here, and a non-empty value always wins over recomposition — which is
            -- what makes the preview the user approves byte-for-byte what runs.
            pending_input TEXT NOT NULL DEFAULT '',
            task_id       TEXT NOT NULL DEFAULT '',
            run_id        TEXT NOT NULL DEFAULT '',
            log_count_at_dispatch INTEGER NOT NULL DEFAULT -1,
            output_text      TEXT NOT NULL DEFAULT '',
            output_truncated INTEGER NOT NULL DEFAULT 0,
            -- 'pending' | 'running' | 'done' | 'error' | 'interrupted' | 'skipped'
            status        TEXT NOT NULL DEFAULT 'pending',
            attempts      INTEGER NOT NULL DEFAULT 0,
            last_error    TEXT NOT NULL DEFAULT '',

            -- ---- the verdict, and where it sends the plan ----
            --
            -- Together these are what turn a list into a state machine. A chain used to advance
            -- because a turn returned text: a reviewer that wrote "this is broken" finished the
            -- plan green, because nothing in the schema could tell the difference between an
            -- answer and a correct one.
            --
            -- A shell command run in this step's repository once the turn lands. Exit code 0 is
            -- the verdict and nothing else is — no parsing, no asking the model whether it thinks
            -- it succeeded. Empty means the step has no check, which is every step authored before
            -- this column existed and every step that is genuinely unverifiable.
            check_command TEXT NOT NULL DEFAULT '',
            -- Where the plan goes next, as step indices. `-1` is "the default": for `on_pass` the
            -- following step, for `on_fail` stopping.
            --
            -- A target **behind** this step is the loop the feature was missing — the reviewer
            -- that sends the implementer back to try again — and it is expressed as an index
            -- rather than as an edge table because the scheduler already selects the
            -- lowest-`pending` step: jumping backwards is resetting rows to `pending`, jumping
            -- forward is marking them `skipped`, and in both cases the existing selector then
            -- picks exactly the right one. No second table, and no second way to be wrong.
            on_pass       INTEGER NOT NULL DEFAULT -1,
            on_fail       INTEGER NOT NULL DEFAULT -1,
            -- What the step that sent the plan here had to say — its answer plus the output of the
            -- check it failed. Written onto the *target*, because a loop back to step 2 walks its
            -- context backwards from step 1 and would otherwise never see why it was sent back.
            feedback      TEXT NOT NULL DEFAULT '',

            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL,
            UNIQUE (chain_id, step_index)
        );

        CREATE INDEX IF NOT EXISTS idx_agent_chain_steps
            ON agent_chain_steps(chain_id, step_index);

        -- A step that is a reviewer: its answer decides whether the plan goes on or goes back to the step
        -- named by `on_fail` (see `chain_review`). A row's existence is what makes a step one, so the
        -- step table itself keeps the shape it had. `exigence` is `correct` or `polished`.
        CREATE TABLE IF NOT EXISTS agent_chain_reviews (
            step_id   TEXT PRIMARY KEY REFERENCES agent_chain_steps(id) ON DELETE CASCADE,
            exigence  TEXT NOT NULL DEFAULT 'correct',
            max_laps  INTEGER NOT NULL DEFAULT 3,
            -- Globs (one per line) of files the worker must not change — the tests and checks the plan
            -- is judged by — and what those files held when the chain was created (`path` → hash, JSON),
            -- so a file the person had already edited is not blamed on the worker.
            protected_paths TEXT NOT NULL DEFAULT '',
            baseline        TEXT NOT NULL DEFAULT ''
        );

        -- One row per time a reviewer sent the work back: how many blocking findings, a hash of what
        -- they said and of the working tree it looked at. What tells "converging" from "going in circles".
        CREATE TABLE IF NOT EXISTS agent_chain_laps (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            chain_id      TEXT NOT NULL REFERENCES agent_chains(id) ON DELETE CASCADE,
            step_id       TEXT NOT NULL,
            lap           INTEGER NOT NULL,
            blocking      INTEGER NOT NULL,
            must_count    INTEGER NOT NULL DEFAULT 0,
            should_count  INTEGER NOT NULL DEFAULT 0,
            findings_hash TEXT NOT NULL DEFAULT '',
            state_hash    TEXT NOT NULL DEFAULT '',
            summary       TEXT NOT NULL DEFAULT '',
            created_at    TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_agent_chain_laps ON agent_chain_laps(chain_id, step_id, lap);

        -- A reusable chain plan: the same three steps you run on every ticket, written once.
        --
        -- Unlike `agent_chains` these are **configuration**, not history — they belong to the
        -- workspace, they carry no run state, and they travel with a backup (see
        -- `backup::snapshot::TABLES`). A template names its agents by id and never snapshots their
        -- routing: a template is meant to follow the roster, which is the opposite of a running
        -- chain, where a snapshot is exactly what keeps it honest.
        CREATE TABLE IF NOT EXISTS workspace_chain_templates (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            description  TEXT NOT NULL DEFAULT '',
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS workspace_chain_template_steps (
            id          TEXT PRIMARY KEY,
            template_id TEXT NOT NULL REFERENCES workspace_chain_templates(id) ON DELETE CASCADE,
            step_index  INTEGER NOT NULL,
            -- The roster row, resolved at the moment a chain is created from this template. An
            -- agent since deleted leaves the step for the user to re-point rather than silently
            -- dropping it.
            agent_id    TEXT NOT NULL DEFAULT '',
            instruction TEXT NOT NULL DEFAULT '',
            gate        INTEGER NOT NULL DEFAULT 0,
            -- The verdict and its targets travel with a template, unlike the repository: a check
            -- command and "if this fails, go back to step 2" mean the same thing in any workspace,
            -- and they are most of what makes a plan worth saving rather than retyping.
            check_command TEXT NOT NULL DEFAULT '',
            on_pass     INTEGER NOT NULL DEFAULT -1,
            on_fail     INTEGER NOT NULL DEFAULT -1,
            UNIQUE (template_id, step_index)
        );

        CREATE INDEX IF NOT EXISTS idx_chain_template_steps
            ON workspace_chain_template_steps(template_id, step_index);

        -- One run of "read this documentation, write the backlog": the source it was derived
        -- from, the Azure Boards target it publishes to, and the stories themselves (in
        -- `story_drafts` below).
        --
        -- Scoped to the WORKSPACE, not to a project, for the same reason the agent roster is: a
        -- requirement is written before there is code to write it against, and a batch derived
        -- from a wiki must not need a repository to exist. `project_id` is therefore nullable and
        -- only carries the repo whose Markdown was read, for the `files` source.
        --
        -- `source_text` is a COPY of what was sent to the model, not a pointer at the wiki page.
        -- The wiki is edited by other people; re-running a generation a week later against a page
        -- that has since changed would silently produce a different backlog under the same title,
        -- and comparing a story against the text it came from would no longer be possible.
        CREATE TABLE IF NOT EXISTS story_batches (
            id            TEXT PRIMARY KEY,
            workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            -- The repository whose files were read, for `source_kind = 'files'`. Null otherwise.
            project_id    TEXT REFERENCES projects(id) ON DELETE SET NULL,
            title         TEXT NOT NULL DEFAULT '',
            -- 'wiki' | 'files' | 'text'
            source_kind   TEXT NOT NULL DEFAULT 'text',
            -- Human-readable provenance: the wiki page paths, the file paths, or '' for pasted text.
            source_ref    TEXT NOT NULL DEFAULT '',
            source_text   TEXT NOT NULL DEFAULT '',
            instructions  TEXT NOT NULL DEFAULT '',
            -- What the generation ran on. Snapshotted like `agent_tasks` does: re-reading the
            -- workspace's routing next month must not rewrite what this batch says it used.
            provider      TEXT NOT NULL DEFAULT '',
            model         TEXT NOT NULL DEFAULT '',
            -- The prompt that produced the stories, frozen for the same reason `source_text` is.
            -- The template lives in `workspace_prompts` with one row per workspace and no history,
            -- and `instructions` above is whatever the rail holds *now* for the next run; neither
            -- can answer "what did this set come out of?" after the fact. Empty means never
            -- generated, or generated before this column existed.
            prompt_template     TEXT NOT NULL DEFAULT '',
            prompt_instructions TEXT NOT NULL DEFAULT '',
            generated_at        TEXT NOT NULL DEFAULT '',
            -- The board target. Empty until the user picks one; every story of the batch publishes
            -- against it, which is what makes "publish selected" a single decision.
            --
            -- '' | 'azure' | 'jira'. Empty reads as Azure, which is what every set predating Jira
            -- was, so no backfill exists or is needed.
            board_provider  TEXT NOT NULL DEFAULT '',
            -- Three opaque strings the host interprets: on Azure the organisation, the project and
            -- the work item type; on Jira the site, the project key and the issue type id. Named for
            -- Azure because that is who defined them first, and shared rather than duplicated
            -- because two parallel sets of columns would leave two ways to say where a set
            -- publishes, one of which is always stale.
            ado_org         TEXT NOT NULL DEFAULT '',
            ado_project     TEXT NOT NULL DEFAULT '',
            work_item_type  TEXT NOT NULL DEFAULT '',
            -- Azure only. Jira has no equivalent, so these stay empty on a Jira target and the
            -- panel doesn't offer them.
            area_path       TEXT NOT NULL DEFAULT '',
            iteration_path  TEXT NOT NULL DEFAULT '',
            tags            TEXT NOT NULL DEFAULT '',
            -- What the model couldn't answer from the documentation. Kept on the batch rather than
            -- on a story because an ambiguity usually spans several of them.
            open_questions  TEXT NOT NULL DEFAULT '[]',
            -- Those questions once somebody answered them: [{"question","answer"}]. Requirements the
            -- documentation was missing, so they accumulate rather than being consumed — every later
            -- generation is given them again, and an answer outlives the question that prompted it.
            question_answers TEXT NOT NULL DEFAULT '[]',
            -- The repositories the acceptance criteria are checked against ("does the code already
            -- do this?"), as a JSON array of project ids. Deliberately NOT `project_id`: that one
            -- records where the source Markdown was read from, and a backlog derived from a wiki is
            -- routinely validated against repos that had nothing to do with writing it. Several,
            -- because one capability is routinely split across a service, its BFF and its jobs, and
            -- a criterion checked against only one of them comes back failing for the wrong reason.
            verify_project_ids TEXT NOT NULL DEFAULT '[]',
            -- Where the `.feature` file is written. One repository, not the set above: the criteria
            -- may live in several places, but a spec file copied into each would be several files
            -- drifting apart.
            feature_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
            -- Superseded by `verify_project_ids`; kept so an older build reading this database still
            -- finds the column it expects. Nothing writes it any more.
            verify_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
            -- What the last verification ran on, and when. Snapshotted like `provider`/`model`
            -- above: a verdict is only worth as much as the engine and the moment that produced it,
            -- and QA has to be able to see both before trusting a green criterion.
            verify_provider TEXT NOT NULL DEFAULT '',
            verify_model    TEXT NOT NULL DEFAULT '',
            verified_at     TEXT NOT NULL DEFAULT '',
            -- 'draft' | 'generating' | 'ready' | 'error'. `generating` is only meaningful inside
            -- the session that set it; a row still saying so at startup is demoted on load.
            status        TEXT NOT NULL DEFAULT 'draft',
            last_error    TEXT NOT NULL DEFAULT '',
            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_story_batches_workspace
            ON story_batches(workspace_id, updated_at DESC);

        -- One user story: what the model proposed, as the user has since edited it, plus where it
        -- ended up on the board.
        --
        -- `work_item_id` is the whole point of keeping these rows after a publish: it is what stops
        -- a second click on "publish" creating a duplicate work item, and what lets the card link
        -- to the real thing. A published story is deliberately still editable here — the edit just
        -- no longer travels to the board, and the card says so.
        CREATE TABLE IF NOT EXISTS story_drafts (
            id            TEXT PRIMARY KEY,
            batch_id      TEXT NOT NULL REFERENCES story_batches(id) ON DELETE CASCADE,
            seq           INTEGER NOT NULL DEFAULT 0,
            title         TEXT NOT NULL DEFAULT '',
            -- "Como <rol>, quiero <capacidad>, para <beneficio>".
            narrative     TEXT NOT NULL DEFAULT '',
            description   TEXT NOT NULL DEFAULT '',
            -- JSON array of strings, one Gherkin criterion per element (each may be multi-line).
            acceptance_criteria TEXT NOT NULL DEFAULT '[]',
            -- Azure Boards' own scale: 1 (critical) to 4 (low). 0 means "leave the field alone".
            priority      INTEGER NOT NULL DEFAULT 0,
            -- REAL, not INTEGER: Azure accepts fractional estimates and half-points are real usage.
            story_points  REAL NOT NULL DEFAULT 0,
            tags          TEXT NOT NULL DEFAULT '',
            notes         TEXT NOT NULL DEFAULT '',
            -- 0 until published; the host's numeric id afterwards. Jira issues have one of these
            -- as well as their key, which is what let this column stay an integer — and what keeps
            -- `work_item_id = 0` meaning "not published yet" on both boards.
            work_item_id  INTEGER NOT NULL DEFAULT 0,
            -- What the board calls it out loud: Jira's 'PROJ-123'. Empty on Azure, where the id is
            -- the name, and the card falls back to '#id'.
            work_item_key TEXT NOT NULL DEFAULT '',
            work_item_url TEXT NOT NULL DEFAULT '',
            -- What the last "check this against the code" run concluded for this story.
            -- '' (never checked) | 'pass' | 'partial' | 'fail' | 'unknown'. Rolled up from the
            -- per-criterion verdicts below rather than taken from the model, so the badge on the
            -- card can never disagree with the criteria it summarises.
            verify_status   TEXT NOT NULL DEFAULT '',
            verify_summary  TEXT NOT NULL DEFAULT '',
            -- JSON array positionally aligned with `acceptance_criteria`: one
            -- {verdict, evidence[], note, covered_by_test} per criterion. Same encoding as the
            -- criteria themselves, and for the same reason — evidence is multi-line.
            verify_criteria TEXT NOT NULL DEFAULT '[]',
            -- When this story's verdicts were produced. Cleared whenever the criteria are edited:
            -- a verdict about text that has since changed is worse than no verdict, because QA
            -- stops looking exactly where the gap now is.
            verified_at     TEXT NOT NULL DEFAULT '',
            -- 'draft' | 'published' | 'error'
            status        TEXT NOT NULL DEFAULT 'draft',
            last_error    TEXT NOT NULL DEFAULT '',
            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_story_drafts_batch
            ON story_drafts(batch_id, seq);

        -- One review session over a work item that already exists on the board.
        --
        -- The review reads Azure and writes nothing back, so before this table a session was worth
        -- exactly what the user had copied out of it before closing the window — three AI runs and
        -- several minutes of reading repositories, gone on a tab switch. What is kept is the review
        -- *as the user left it*: the story text they edited, and the proposals that survived their
        -- triage.
        --
        -- A row is one **session**, not one work item. Re-reviewing #4821 next sprint is a new row,
        -- because the interesting question is what the review said *then* versus what it says now;
        -- the three stages of a single sitting share one id and update in place, because they are
        -- one review answering in three parts.
        --
        -- Deliberately a snapshot and deliberately not reconciled: the item on Azure moves under it
        -- and this row does not follow. That is what makes it a record. The screen says so when it
        -- reopens one, and reloading from Azure is one click away.
        CREATE TABLE IF NOT EXISTS work_item_reviews (
            id             TEXT PRIMARY KEY,
            workspace_id   TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            -- Where the item lives, so a reopened session can go back for a fresh copy.
            ado_org        TEXT NOT NULL DEFAULT '',
            work_item_id   INTEGER NOT NULL DEFAULT 0,
            work_item_type TEXT NOT NULL DEFAULT '',
            work_item_url  TEXT NOT NULL DEFAULT '',
            -- The title as the user last had it, which is what the history list shows. Not
            -- necessarily Azure's: editing the local copy is the point of the screen.
            title          TEXT NOT NULL DEFAULT '',
            -- The whole session as JSON — story text, criteria, and each stage's proposals with
            -- what was dismissed. One blob rather than a table per proposal kind: nothing queries
            -- inside it, and the shape belongs to the screen that wrote it.
            payload        TEXT NOT NULL DEFAULT '{}',
            -- What produced it. Snapshotted like `story_batches.model` and for the same reason: a
            -- judgement is worth what the engine behind it was, and re-reading today's routing
            -- would rewrite the past.
            engine         TEXT NOT NULL DEFAULT '',
            model          TEXT NOT NULL DEFAULT '',
            version        TEXT NOT NULL DEFAULT '',
            created_at     TEXT NOT NULL,
            updated_at     TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_work_item_reviews_workspace
            ON work_item_reviews(workspace_id, updated_at DESC);

        -- One page of generated technical documentation, before and after the user edits it.
        --
        -- `project_id` is what makes the two scopes one table rather than two. A **repository**
        -- document names the repo it describes; a **workspace** document names none, because its
        -- subject is precisely what happens *between* the repositories — how they integrate and
        -- what they solve together. That is not a missing project_id, it is a different question,
        -- so `scope` says which on the row rather than leaving the reader to infer it from a null.
        --
        -- `content` is the document as it stands: generated once, then edited by hand, with no
        -- record of which words came from which. Keeping the model's original alongside was
        -- considered and dropped — a diff nobody reads costs a column and invites the question of
        -- which one publishes.
        --
        -- The publish target lives here rather than on the workspace because a team routinely puts
        -- its architecture page in one wiki and a service's runbook in another, and because the
        -- page path is per-document by nature.
        CREATE TABLE IF NOT EXISTS doc_pages (
            id            TEXT PRIMARY KEY,
            workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            -- The repository this documents. Null for a workspace-scope document.
            project_id    TEXT REFERENCES projects(id) ON DELETE CASCADE,
            -- 'repo' | 'workspace'
            scope         TEXT NOT NULL DEFAULT 'repo',
            title         TEXT NOT NULL DEFAULT '',
            -- Markdown, which is what an Azure DevOps wiki page is.
            content       TEXT NOT NULL DEFAULT '',
            -- Where it publishes. Empty until the user picks a target.
            ado_org       TEXT NOT NULL DEFAULT '',
            ado_project   TEXT NOT NULL DEFAULT '',
            wiki_id       TEXT NOT NULL DEFAULT '',
            wiki_name     TEXT NOT NULL DEFAULT '',
            -- Wiki-absolute, e.g. '/Servicios/Checkout API'.
            page_path     TEXT NOT NULL DEFAULT '',
            published_at  TEXT NOT NULL DEFAULT '',
            published_url TEXT NOT NULL DEFAULT '',
            -- What generated it. Snapshotted like `story_batches.model`: documentation is only
            -- worth what the engine that read the code was, and re-reading today's routing would
            -- rewrite what a page published last month says about itself.
            engine        TEXT NOT NULL DEFAULT '',
            model         TEXT NOT NULL DEFAULT '',
            version       TEXT NOT NULL DEFAULT '',
            -- 'draft' | 'generating' | 'ready' | 'error'. `generating` is only meaningful inside
            -- the session that set it; a row still saying so at startup is demoted on load.
            status        TEXT NOT NULL DEFAULT 'draft',
            last_error    TEXT NOT NULL DEFAULT '',
            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_doc_pages_workspace
            ON doc_pages(workspace_id, updated_at DESC);

        -- MCP servers configured per workspace; written out as a --mcp-config JSON file for
        -- headless `claude -p` invocations against any project in the workspace.
        CREATE TABLE IF NOT EXISTS workspace_mcps (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            command      TEXT NOT NULL,
            args         TEXT NOT NULL DEFAULT '',
            env          TEXT NOT NULL DEFAULT '',
            enabled      INTEGER NOT NULL DEFAULT 1,
            created_at   TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS app_settings (
            key   TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        -- Persisted record of every AI chat question/answer turn, scoped per project — the
        -- chat itself (chatStore) only lives in memory for the session, so without this a
        -- restart silently loses everything that was ever asked. `session_id` is the Claude
        -- Code session these turns can be `--resume`d under; rows sharing one `session_id`
        -- reconstruct a full conversation, letting the UI list/reopen/continue past chats
        -- instead of only ever having one ongoing conversation per project.
        CREATE TABLE IF NOT EXISTS activity_log (
            id          TEXT PRIMARY KEY,
            project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            session_id  TEXT,
            question    TEXT NOT NULL,
            answer      TEXT NOT NULL,
            created_at  TEXT NOT NULL
        );

        -- Persisted record of every finished PR review / pre-commit analysis run — like
        -- `activity_log` above, `jobsStore` on the frontend only lives in memory for the
        -- session, so without this a restart silently loses every past review/analysis
        -- result. Only successful/errored *completed* runs are recorded (there's nothing
        -- meaningful to reopen from a run that was still in flight when the app closed).
        CREATE TABLE IF NOT EXISTS job_history (
            id           TEXT PRIMARY KEY,
            project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            kind         TEXT NOT NULL,
            label        TEXT NOT NULL,
            custom_label TEXT,
            status       TEXT NOT NULL,
            result       TEXT,
            error        TEXT,
            meta         TEXT NOT NULL DEFAULT '{}',
            created_at   TEXT NOT NULL
        );

        -- The same record as `job_history`, for the work that belongs to no repository: a pull
        -- request reviewed straight from its link, with nothing cloned. Such a review can't be
        -- filed against a project (there isn't one, and inventing a row for a repo the user
        -- doesn't have would put a phantom in the sidebar), yet it is still something that
        -- happened and is worth reopening — so it is filed against the WORKSPACE it was run in.
        -- That is also the scope the user sees it at: it shows in Activity whichever repository
        -- of the workspace is open, and disappears on switching to another workspace.
        CREATE TABLE IF NOT EXISTS workspace_activity (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            kind         TEXT NOT NULL,
            label        TEXT NOT NULL,
            custom_label TEXT,
            status       TEXT NOT NULL,
            result       TEXT,
            error        TEXT,
            meta         TEXT NOT NULL DEFAULT '{}',
            created_at   TEXT NOT NULL
        );

        -- A user-given rename for a chat conversation (`activity_log` rows grouped by
        -- `session_id`) — conversations don't otherwise have a row of their own to attach a
        -- title to, since they're just a GROUP BY over individual question/answer turns.
        CREATE TABLE IF NOT EXISTS conversation_titles (
            session_id  TEXT PRIMARY KEY,
            project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            title       TEXT NOT NULL,
            updated_at  TEXT NOT NULL
        );

        -- ===================== API client (per workspace) =====================
        -- Scoped to a WORKSPACE, not to a project: a collection describes a *service*, and the
        -- several repos of one workspace (frontend, backend, infra) normally talk to the same
        -- one — scoping per repo would mean re-creating the same collection in each. Scoping per
        -- workspace also keeps environments and the cookie jar from leaking a staging session
        -- from one client's workspace into another's.
        --
        -- Only the roots carry `workspace_id`: folders and requests reach it through their
        -- collection, so there is exactly one place a row's workspace can be wrong.
        --
        -- The editable content of a request lives in one `spec` JSON blob rather than in
        -- columns, so adding a protocol, an auth scheme or a body mode never needs a migration.

        CREATE TABLE IF NOT EXISTS api_collections (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL DEFAULT '' REFERENCES workspaces(id) ON DELETE CASCADE,
            -- 'workspace' or 'global' — see `note_books.scope`, which states the whole design.
            --
            -- Collections are the one scoped thing that also travels between machines, so this
            -- column has a second rule: it is *local placement*, never the host's decision.
            -- `api_sync::comparable` strips it before diffing and `localise_collection` restores
            -- the local value on every pull, the same way `sort_order` and `pinned` are handled.
            scope        TEXT NOT NULL DEFAULT 'workspace',
            name        TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            -- JSON AuthConfig; '' = nothing configured (children fall through to "none").
            auth        TEXT NOT NULL DEFAULT '',
            pre_script  TEXT NOT NULL DEFAULT '',
            post_script TEXT NOT NULL DEFAULT '',
            -- JSON ApiVariable[] — collection-scoped variables.
            variables   TEXT NOT NULL DEFAULT '[]',
            sort_order  INTEGER NOT NULL DEFAULT 0,
            -- Pinned collections sort above the rest, whatever their sort_order.
            pinned      INTEGER NOT NULL DEFAULT 0,
            created_at  TEXT NOT NULL,
            updated_at  TEXT NOT NULL
        );

        -- Folders nest arbitrarily (`parent_id` self-references); NULL means "directly under the
        -- collection". Kept as a separate table from requests so a folder can carry its own
        -- auth/scripts, which requests inherit.
        CREATE TABLE IF NOT EXISTS api_folders (
            id            TEXT PRIMARY KEY,
            collection_id TEXT NOT NULL REFERENCES api_collections(id) ON DELETE CASCADE,
            parent_id     TEXT REFERENCES api_folders(id) ON DELETE CASCADE,
            name          TEXT NOT NULL,
            description   TEXT NOT NULL DEFAULT '',
            auth          TEXT NOT NULL DEFAULT '',
            pre_script    TEXT NOT NULL DEFAULT '',
            post_script   TEXT NOT NULL DEFAULT '',
            sort_order    INTEGER NOT NULL DEFAULT 0,
            created_at    TEXT NOT NULL,
            -- Carried so a restore and a shared-workspace pull can both resolve last-write-wins on
            -- a folder the same way they do on a request.
            updated_at    TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_api_folders_parent
            ON api_folders (collection_id, parent_id, sort_order);

        CREATE TABLE IF NOT EXISTS api_requests (
            id            TEXT PRIMARY KEY,
            collection_id TEXT NOT NULL REFERENCES api_collections(id) ON DELETE CASCADE,
            folder_id     TEXT REFERENCES api_folders(id) ON DELETE CASCADE,
            name          TEXT NOT NULL,
            -- http | graphql | websocket | socketio | grpc | mqtt
            protocol      TEXT NOT NULL DEFAULT 'http',
            -- Denormalized out of `spec` purely so the tree can render method+URL without
            -- parsing every blob.
            method        TEXT NOT NULL DEFAULT 'GET',
            url           TEXT NOT NULL DEFAULT '',
            -- JSON ApiRequestSpec: params, headers, body, auth, scripts, protocol settings.
            spec          TEXT NOT NULL DEFAULT '{}',
            sort_order    INTEGER NOT NULL DEFAULT 0,
            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_api_requests_parent
            ON api_requests (collection_id, folder_id, sort_order);

        -- Environments are global too. Exactly one row has `is_global = 1`: the "Globals"
        -- pseudo-environment, which is always in scope and can't be deleted or switched away
        -- from (see `ensure_globals_environment`).
        CREATE TABLE IF NOT EXISTS api_environments (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL DEFAULT '' REFERENCES workspaces(id) ON DELETE CASCADE,
            name        TEXT NOT NULL,
            -- JSON ApiVariable[] — initial vs current value, secret flag, enabled flag.
            variables   TEXT NOT NULL DEFAULT '[]',
            is_global   INTEGER NOT NULL DEFAULT 0,
            sort_order  INTEGER NOT NULL DEFAULT 0,
            created_at  TEXT NOT NULL,
            updated_at  TEXT NOT NULL DEFAULT ''
        );

        -- Every send, whether or not it came from a saved request (`request_id` is NULL for
        -- ad-hoc sends). `snapshot` holds the full request spec + response so an old entry can
        -- be replayed or restored into the builder exactly as it was.
        CREATE TABLE IF NOT EXISTS api_history (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL DEFAULT '' REFERENCES workspaces(id) ON DELETE CASCADE,
            request_id  TEXT,
            name        TEXT NOT NULL DEFAULT '',
            protocol    TEXT NOT NULL DEFAULT 'http',
            method      TEXT NOT NULL DEFAULT '',
            url         TEXT NOT NULL DEFAULT '',
            status      INTEGER,
            duration_ms INTEGER,
            size_bytes  INTEGER,
            snapshot    TEXT NOT NULL DEFAULT '{}',
            created_at  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_api_history_time ON api_history (workspace_id, created_at DESC);

        -- The cookie jar. Persisted rather than kept in the reqwest client because the client is
        -- rebuilt per request (per-request SSL/proxy/redirect overrides make a shared client
        -- impossible), so nothing in the transport layer can hold jar state across sends.
        CREATE TABLE IF NOT EXISTS api_cookies (
            id         TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL DEFAULT '' REFERENCES workspaces(id) ON DELETE CASCADE,
            domain     TEXT NOT NULL,
            path       TEXT NOT NULL DEFAULT '/',
            name       TEXT NOT NULL,
            value      TEXT NOT NULL DEFAULT '',
            secure     INTEGER NOT NULL DEFAULT 0,
            http_only  INTEGER NOT NULL DEFAULT 0,
            expires    TEXT,
            updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_api_cookies_key
            ON api_cookies (workspace_id, domain, path, name);

        -- What was deleted, and when. A deletion has to leave a trace: to anything reading changes
        -- since a point in time — a shared workspace, another machine — "absent" and "not created
        -- yet" are the same observation, so without this row a delete would be undone by the next
        -- pull instead of travelling.
        --
        -- Recorded for every workspace, not only shared ones: a workspace can be shared after the
        -- fact, and a deletion history that started when sharing did would resurrect everything
        -- removed before it.
        CREATE TABLE IF NOT EXISTS api_tombstones (
            id           TEXT NOT NULL,
            workspace_id TEXT NOT NULL,
            -- collection | folder | request | environment
            kind         TEXT NOT NULL,
            deleted_at   TEXT NOT NULL,
            -- The collection the deleted row belonged to ('' for environments, which belong to a
            -- workspace). Sharing is per collection, so a push has to be able to select the
            -- tombstones of *its* subtree and no one else's.
            collection_id TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (workspace_id, kind, id)
        );

        -- ---------------------------------------------------------------------
        -- Collaboration: one shared collection per row
        -- ---------------------------------------------------------------------

        -- Which collections are shared on the user's Supabase project, and where each one's sync
        -- has got to. The share TOKEN is not here — it is the credential, and lives in the OS
        -- credential store (see `secrets::supabase_share_token`).
        --
        -- `workspace_id` is denormalised from the collection so the collaboration panel can group
        -- shares by workspace without loading every tree.
        --
        -- Deliberately NOT a foreign key onto `api_collections`. The row has to exist both before
        -- the collection does (accepting an invitation registers the share, and the first pull is
        -- what creates the collection) and after it stops (deleting a shared collection has to
        -- stay shared long enough for the tombstone to be pushed, or the deletion never reaches
        -- anyone else). A cascade would break the first case and silently swallow the second.
        CREATE TABLE IF NOT EXISTS api_shared_collections (
            collection_id TEXT PRIMARY KEY,
            workspace_id  TEXT NOT NULL,
            -- The Supabase project this particular share lives on. Per share, not per install:
            -- hosting your own collections and accepting an invitation to a collection on someone
            -- else's project are both normal, and often at the same time. A single global URL made
            -- the second invitation silently break the first.
            project_url   TEXT NOT NULL DEFAULT '',
            -- The name the remote knows it by; shown while joining, before the tree has it.
            remote_name   TEXT NOT NULL DEFAULT '',
            -- 'owner' for whoever created the share, 'member' for whoever accepted an invitation.
            -- Purely informational: the token grants the same rights to both.
            role          TEXT NOT NULL DEFAULT 'owner',
            -- Newest server `synced_at` already applied — where the next pull starts.
            cursor        TEXT NOT NULL DEFAULT '',
            -- Newest server `synced_at` the watermark probe has *seen*. A pull is only worth
            -- running when this is ahead of `cursor`.
            watermark     TEXT NOT NULL DEFAULT '',
            last_sync_at  TEXT NOT NULL DEFAULT '',
            last_error    TEXT NOT NULL DEFAULT '',
            created_at    TEXT NOT NULL
        );

        -- The common ancestor of a three-way merge: what each record looked like the last time this
        -- machine and the server agreed about it.
        --
        -- Without it, "someone else changed this" and "I changed this" are indistinguishable, and
        -- the only available policy is last-write-wins — which silently drops the losing edit. With
        -- it, a record whose local timestamp moved *and* whose remote timestamp moved is a conflict
        -- to be shown, not a coin toss to be resolved.
        CREATE TABLE IF NOT EXISTS api_sync_base (
            collection_id TEXT NOT NULL,
            kind          TEXT NOT NULL,
            id            TEXT NOT NULL,
            -- The record's `updated_at` at the moment of agreement, as the *remote* carried it.
            base_updated_at TEXT NOT NULL,
            PRIMARY KEY (collection_id, kind, id)
        );

        -- Records frozen pending a decision: neither applied nor pushed until the user picks a
        -- side. Holds the incoming payload verbatim so "take theirs" needs no second round trip,
        -- and so the diff can be shown without one either.
        CREATE TABLE IF NOT EXISTS api_sync_conflicts (
            collection_id     TEXT NOT NULL,
            kind              TEXT NOT NULL,
            id                TEXT NOT NULL,
            remote_payload    TEXT NOT NULL,
            remote_updated_at TEXT NOT NULL,
            local_updated_at  TEXT NOT NULL,
            /* 1 when the incoming change is a deletion rather than an edit. */
            remote_deleted    INTEGER NOT NULL DEFAULT 0,
            detected_at       TEXT NOT NULL,
            PRIMARY KEY (collection_id, kind, id)
        );

        -- ---------------------------------------------------------------------
        -- Database workspace
        -- ---------------------------------------------------------------------
        --
        -- Scoped to the workspace, exactly like `api_collections`: a database is a property of the
        -- service a workspace's repositories talk to, not of any one repository, so switching
        -- repository must not change which databases are on screen.
        --
        -- **No password column, by construction.** Credentials live in the OS keychain under
        -- `db-password:<id>` (see `datasource::password_key`). This table is a plain-text file in
        -- the user's config directory; a database password in it would be readable by anything that
        -- can read a file.
        -- A folder in the connection tree, as a row of its own. The same split as `remote_groups`
        -- below, for the same reason and with the same trade-offs: connections carry `group_name`
        -- as text and that is what puts one in a group, while this table owns only the group's
        -- *existence* — the one thing the string alone cannot express is a group with nothing in
        -- it, which is exactly the state between creating a folder and filling it.
        CREATE TABLE IF NOT EXISTS db_groups (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL DEFAULT '' REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            -- 'workspace' or 'global' — see `note_books.scope`.
            --
            -- A group is a *name*, not a container, so re-scoping one only means anything if its
            -- members go with it: `set_group_scope` rewrites the connections too, because a group
            -- whose members are invisible renders as an empty folder rather than as a group.
            scope        TEXT NOT NULL DEFAULT 'workspace',
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL
        );
        -- One row per name per workspace. The tree renders a group once whether it is here, implied
        -- by a connection, or both, so a duplicate would be invisible in the UI and confusing in
        -- the data.
        --
        -- Note what this does *not* say now that groups can be global: a global group "Prod" and a
        -- workspace group "Prod" are two rows with different `workspace_id`, so the index permits
        -- both, and `groupConnections` merges them into one bucket on screen. That is why the three
        -- group writers address `(workspace_id = ?1 OR scope = 'global')` rather than
        -- `workspace_id = ?1` — otherwise a rename would move half of a bucket. Making the index
        -- span both scopes instead would mean rebuilding the table, which SQLite has no ALTER for.
        CREATE UNIQUE INDEX IF NOT EXISTS idx_db_groups_name
            ON db_groups (workspace_id, name);

        CREATE TABLE IF NOT EXISTS db_connections (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL DEFAULT '' REFERENCES workspaces(id) ON DELETE CASCADE,
            -- 'workspace' or 'global' — see `note_books.scope`.
            scope        TEXT NOT NULL DEFAULT 'workspace',
            name         TEXT NOT NULL,
            -- Free text, and the sole record of *membership* — see `db_groups` above for what that
            -- table adds and why it deliberately isn't a foreign key. Empty means ungrouped, which
            -- the tree shows as a bucket of its own rather than as a group named "".
            group_name   TEXT NOT NULL DEFAULT '',
            -- postgres | supabase | sqlserver | iris | mongodb | redis
            kind         TEXT NOT NULL,
            -- JSON: host, port, database, user, url, ssl, options, read_only, timeout. One blob
            -- rather than columns for the same reason `api_requests` keeps a `spec` — a new engine
            -- or a new driver option ships without a migration.
            spec         TEXT NOT NULL DEFAULT '{}',
            -- Tints the connection's row and its consoles' tabs, so "am I on production?" is
            -- answerable at a glance rather than by reading a hostname.
            color        TEXT NOT NULL DEFAULT '',
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );

        -- A saved SQL/Mongo console. Its own table rather than a file on disk because a console is
        -- bound to a connection (and to a database within it) and is meaningless without one.
        CREATE TABLE IF NOT EXISTS db_consoles (
            id            TEXT PRIMARY KEY,
            connection_id TEXT NOT NULL REFERENCES db_connections(id) ON DELETE CASCADE,
            name          TEXT NOT NULL,
            body          TEXT NOT NULL DEFAULT '',
            -- Which database/namespace and schema the console is pointed at. Stored so reopening it
            -- lands where it was left, rather than on the connection's default.
            database_name TEXT NOT NULL DEFAULT '',
            schema_name   TEXT NOT NULL DEFAULT '',
            sort_order    INTEGER NOT NULL DEFAULT 0,
            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL
        );

        -- Every statement that ran, with what it cost.
        --
        -- `connection_id` deliberately carries no foreign key: deleting a connection must not erase
        -- the record of what was run against it. `connection_name` is denormalized for the same
        -- reason — it is the only thing left naming the connection once the row is gone.
        CREATE TABLE IF NOT EXISTS db_query_history (
            id              TEXT PRIMARY KEY,
            workspace_id    TEXT NOT NULL DEFAULT '' REFERENCES workspaces(id) ON DELETE CASCADE,
            connection_id   TEXT NOT NULL DEFAULT '',
            connection_name TEXT NOT NULL DEFAULT '',
            statement       TEXT NOT NULL,
            database_name   TEXT NOT NULL DEFAULT '',
            duration_ms     INTEGER NOT NULL DEFAULT 0,
            row_count       INTEGER NOT NULL DEFAULT 0,
            -- Empty when the statement succeeded. Kept rather than dropped: a failed statement is
            -- the one most worth finding again, because it is about to be fixed and re-run.
            error           TEXT NOT NULL DEFAULT '',
            ran_at          TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_db_history_time
            ON db_query_history (workspace_id, ran_at DESC);

        -- A folder in the host tree, as a row of its own.
        --
        -- Hosts still carry `group_name` as text and that is still what puts a host in a group —
        -- this table does not own the membership, it owns the group's *existence*. The reason is
        -- the one thing the string alone cannot express: a group with nothing in it. Creating a
        -- folder and then filling it is the order people actually work in, and with membership as
        -- the only record, a folder vanishes the moment you empty it — including between creating
        -- it and dragging the first host in.
        --
        -- Keeping membership as text rather than a foreign key is deliberate too: a host whose
        -- group row is missing is still a host, in a group that renders from its own name. There is
        -- no orphan state to repair.
        CREATE TABLE IF NOT EXISTS remote_groups (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL DEFAULT '' REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL
        );
        -- One row per name per workspace. The tree renders a group once whether it is here, implied
        -- by a host, or both, so a duplicate would be invisible in the UI and confusing in the data.
        CREATE UNIQUE INDEX IF NOT EXISTS idx_remote_groups_name
            ON remote_groups (workspace_id, name);

        -- A machine reachable over SSH, SFTP, FTP or FTPS: what it can do is decided by the `kind`
        -- inside `spec` — see `remotes::RemoteKind`.
        CREATE TABLE IF NOT EXISTS remote_hosts (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL DEFAULT '' REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            -- Free text, and still the sole record of *membership* — see `remote_groups` above for
            -- what that table adds and why it deliberately isn't a foreign key. Nesting is what
            -- the one-level shape gives up, and an estate deep enough to need it wants tags rather
            -- than deeper folders anyway.
            group_name   TEXT NOT NULL DEFAULT '',
            -- JSON: kind, host, port, user, auth, key_file, jump, os, options, command, screen,
            -- forwards, ftp. One blob rather than columns for the same reason `db_connections.spec`
            -- is one — a new flag ships without a migration. Never holds a password.
            spec         TEXT NOT NULL DEFAULT '{}',
            -- Tints the host's row and its sessions' tabs, so "am I on production?" is answerable
            -- at a glance rather than by reading a hostname.
            color        TEXT NOT NULL DEFAULT '',
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );

        -- What was opened against which host, and whether it worked.
        --
        -- `host_id` deliberately carries no foreign key, and `host_name` is denormalized, for the
        -- reason `db_query_history` gives: deleting a host must not erase the record of what was
        -- done with it, and the name is the only thing left naming it afterwards.
        CREATE TABLE IF NOT EXISTS remote_log (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL DEFAULT '' REFERENCES workspaces(id) ON DELETE CASCADE,
            host_id      TEXT NOT NULL DEFAULT '',
            host_name    TEXT NOT NULL DEFAULT '',
            -- session | forward | screen | files
            kind         TEXT NOT NULL,
            detail       TEXT NOT NULL DEFAULT '',
            -- Empty when it worked. Kept rather than dropped: a failure is the entry most worth
            -- finding again, because it is the one about to be diagnosed.
            error        TEXT NOT NULL DEFAULT '',
            at           TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_remote_log_time ON remote_log (workspace_id, at DESC);

        -- A command to send into a session. Scoped to the workspace, not to a host: the point of a
        -- snippet is that it runs on more than one of them.
        CREATE TABLE IF NOT EXISTS remote_snippets (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL DEFAULT '' REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            body         TEXT NOT NULL DEFAULT '',
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );

        -- A book in the Notes workspace: one shelf of notes.
        --
        -- Nested, unlike `remote_groups` — and the difference is not taste. A host list is an
        -- inventory of a few dozen machines that reads better flat; notes are written over years
        -- and the thing that keeps them findable is the shape the author gave them, which is a
        -- hierarchy. `parent_id` is a real foreign key onto this same table (Remote's
        -- `group_name` is free text on purpose; see that table) because a book here is
        -- addressed by identity: it can be renamed and moved without every note inside it having
        -- to be rewritten.
        --
        -- ON DELETE CASCADE onto itself removes the subtree. What it does *not* remove is the
        -- notes — see `notes.book_id`.
        CREATE TABLE IF NOT EXISTS note_books (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            -- 'workspace' (the default, and what every row was before this column) or 'global'.
            --
            -- A global book sits on every workspace's shelf. `workspace_id` keeps its foreign key
            -- and its cascade and becomes the book's *home*: where it was made, and what
            -- `queries::rehome_global_rows` moves it out of when that workspace is deleted. There
            -- is no third spelling — a global row cannot be `workspace_id = ''`, because the
            -- column references `workspaces(id)` and SQLite will not take a non-null value with
            -- no parent row.
            scope        TEXT NOT NULL DEFAULT 'workspace',
            -- Null is the root of the tree, which is a real place: an unfiled note is the normal
            -- state of a note that was just written, not an error to be corrected.
            parent_id    TEXT REFERENCES note_books(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            -- Tints the book's glyph, the same affordance `remote_hosts.color` gives a host:
            -- "which of these is work and which is the runbook" answered without reading.
            color        TEXT NOT NULL DEFAULT '',
            -- The repository whose Markdown files "Send to Notes" files here, or empty for a book
            -- made by hand. Found by this and never by name, so the book can be renamed, moved or
            -- coloured like any other and the next file from that repository still lands in it —
            -- the same rule `diagram_folders.origin_project_id` keeps. Also added by
            -- `add_repo_origin_to_notes` for older databases.
            origin_project_id TEXT NOT NULL DEFAULT '',
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_note_books_tree
            ON note_books (workspace_id, parent_id, sort_order);

        -- A Markdown note.
        --
        -- Three of these columns are derived from `content` and stored anyway — `excerpt`,
        -- `word_count`, and the `tags` array. That is deliberate, and it is the single decision
        -- this table exists to make: **the note list must never carry note bodies.** A workspace
        -- with four hundred notes is a few megabytes of Markdown, and the sidebar renders titles.
        -- `list_notes` therefore projects every column *except* `content`, and the card in the
        -- gallery gets its two lines of preview from `excerpt` rather than from slicing a body
        -- nobody loaded. The bodies arrive one at a time through `get_note`.
        --
        -- The cost of that is an invariant: whatever writes `content` must rewrite the derived
        -- columns in the same statement. `note_queries::save_note` is the only writer, and it
        -- computes all three — which is why the derivation lives in Rust rather than being
        -- passed in by the caller.
        CREATE TABLE IF NOT EXISTS notes (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            -- Denormalised from the book this note is in, and the only column here that is a copy
            -- of something else. It buys the property `load_tree` is built on: the notes read
            -- stays one statement with no join, which is what makes the whole workspace's note
            -- list affordable to hold at once.
            --
            -- The cost is an invariant, and it is narrow: exactly three writers set it —
            -- `create_note` and `move_note` inherit it from the destination book, and
            -- `set_book_scope` rewrites the subtree. Nothing else may write it.
            scope        TEXT NOT NULL DEFAULT 'workspace',
            -- Every note belongs to a book: the Notes view browses books and shows what is inside
            -- them, so a note outside every book is a note with no surface to be reached from.
            -- `file_loose_notes_into_a_book` brought the rows written under the old rule inside,
            -- and `note_queries::create_note` takes a non-optional book id.
            --
            -- The column stays nullable and the action stays SET NULL, because neither is what
            -- enforces the rule and changing them would mean rebuilding the table on every
            -- existing database. `note_queries::delete_book` moves the subtree's notes to the trash
            -- in the same transaction and *before* the books, so this clause only ever fires on a
            -- trashed note — which `restore_note` files into a book again — and is otherwise the
            -- backstop that would leave a visible orphan rather than a dangling reference.
            book_id    TEXT REFERENCES note_books(id) ON DELETE SET NULL,
            title        TEXT NOT NULL DEFAULT '',
            content      TEXT NOT NULL DEFAULT '',
            -- First prose of the body, marks stripped, capped. Derived; see above.
            excerpt      TEXT NOT NULL DEFAULT '',
            -- JSON array of strings. A join table would count tags in SQL, but the whole note
            -- list is already in memory for the sidebar, so counting there is a pass over a few
            -- hundred rows — against which a second table costs a join on every read and a
            -- transaction on every save.
            tags         TEXT NOT NULL DEFAULT '[]',
            pinned       INTEGER NOT NULL DEFAULT 0,
            -- Derived; see above. Stored so the gallery can sort and label by length without
            -- reading a single body.
            word_count   INTEGER NOT NULL DEFAULT 0,
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL,
            -- '' on a live note, the moment it was trashed on one in the trash — see
            -- `note_queries::trash_note`. Also added by `add_trash_to_notes` for older databases.
            deleted_at   TEXT NOT NULL DEFAULT '',
            -- The Markdown file of a working tree this note mirrors: the project, and the path in
            -- it. Both empty for a note that lives only here, which is every note made before the
            -- pair. Non-empty makes the note a mirror, like a diagram with an `origin_path`: every
            -- save writes the file, every open re-reads it. Also added by `add_repo_origin_to_notes`.
            origin_project_id TEXT NOT NULL DEFAULT '',
            origin_path  TEXT NOT NULL DEFAULT ''
        );
        -- The gallery's default order, and the sidebar's: most recently touched first.
        CREATE INDEX IF NOT EXISTS idx_notes_recent ON notes (workspace_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_notes_book ON notes (book_id, sort_order);

        -- A note skeleton the user starts from.
        --
        -- Only the user's own. The templates that ship with the app are a TypeScript constant
        -- (`lib/notes/builtinTemplates.ts`) and not seeded rows, for two reasons: seeded rows
        -- would need a migration every time one is improved, and — the deciding one — they have
        -- to be translated. A row holds one language; a constant is read through `translate` and
        -- follows the user's.
        CREATE TABLE IF NOT EXISTS note_templates (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            description  TEXT NOT NULL DEFAULT '',
            -- A lucide icon name, so a template is recognisable in the picker before it is read.
            icon         TEXT NOT NULL DEFAULT 'file-text',
            content      TEXT NOT NULL DEFAULT '',
            -- Applied to every note made from it, so a template carries its filing as well as its
            -- shape. JSON array, same as `notes.tags`.
            tags         TEXT NOT NULL DEFAULT '[]',
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_note_templates_workspace
            ON note_templates (workspace_id, sort_order);

        -- A folder in the Diagrams tree.
        --
        -- Column for column the same as `note_books`, and that is the point rather than an
        -- accident: the two trees are one gesture over two kinds of document, so the queries, the
        -- drag rules and the recursive delete are all the same shape. Anyone reading one has read
        -- the other.
        CREATE TABLE IF NOT EXISTS diagram_folders (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            -- Null is the root, which is a real place — see `diagrams.folder_id`.
            parent_id    TEXT REFERENCES diagram_folders(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            color        TEXT NOT NULL DEFAULT '',
            -- The repository whose `.dbml` files this folder collects, or '' for an ordinary
            -- folder the user made. Set once, when the first schema is opened from that
            -- repository, and never read as a name: the folder can be renamed, moved and
            -- coloured like any other, and two repositories called `api` still get one folder
            -- each. See `diagrams.origin_project_id`.
            origin_project_id TEXT NOT NULL DEFAULT '',
            -- Whose tree the folder is in: '' for Diagramas, 'arch' for Arquitectura. The two apps
            -- share these tables and each hides the other's documents, so each must hide the
            -- other's folders too. Also added by `add_app_to_diagram_folders`.
            app          TEXT NOT NULL DEFAULT '',
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_diagram_folders_tree
            ON diagram_folders (workspace_id, parent_id, sort_order);

        -- A diagram.
        --
        -- Workspace-scoped like a note, and for the same reason: an architecture diagram describes
        -- the system, not a checkout, and it must not change when you click a different repository.
        --
        -- **`folder_id` is nullable and null means the root**, which is where a diagram created
        -- from the gallery lands. This is the one place the Diagrams tree deliberately parts from
        -- `notes`, which forces every note into a book: filing is a decision worth postponing until
        -- after the thing exists, and the explorer draws the root as a real destination.
        --
        -- **`doc` is opaque to this layer and `format` says what it is.** Today an embedded draw.io
        -- writes mxGraph XML (`format = 'mxgraph'`); the column exists so that a second editor, or
        -- a change of mind about the first, is a new value here rather than a rewrite of every row
        -- and every query. Nothing in Rust parses `doc` except `shape_count`, which switches on
        -- this column and falls back to zero for a dialect it does not know.
        -- Past versions of a note or a diagram.
        --
        -- One table for both, because a version is the same three facts either way — which
        -- document, when, and what it said — and two tables would be two sets of pruning rules to
        -- keep in step. `kind` is 'note' or 'diagram'; `doc_id` is deliberately *not* a foreign key
        -- to either table: a version's whole job is to outlive a mistake, and a cascade that
        -- deleted the history along with the document would delete it exactly when it is wanted.
        -- `prune_versions` handles the rows a deleted document leaves behind.
        --
        -- **Why this exists at all**: notes and diagrams autosave, and they are the two workspaces
        -- whose content is original rather than a reflection of something on disk. Everywhere else
        -- in the app the file system or git is the undo; here there was none, so a select-all and
        -- a keystroke was final once the editor session ended. The DBML workbench next door has had
        -- a history panel since it shipped, which is what made the absence conspicuous.
        CREATE TABLE IF NOT EXISTS doc_versions (
            id         TEXT PRIMARY KEY,
            kind       TEXT NOT NULL,
            doc_id     TEXT NOT NULL,
            -- The full text as it was. Not a diff: these documents are kilobytes, the reader wants
            -- to *restore* one rather than reconstruct it, and a chain of diffs is a chain that
            -- breaks in the middle.
            content    TEXT NOT NULL,
            -- The title at the time, so a restored version can put the name back too — renaming is
            -- one of the things people undo.
            title      TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_doc_versions_doc
            ON doc_versions (kind, doc_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS diagrams (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            folder_id    TEXT REFERENCES diagram_folders(id) ON DELETE SET NULL,
            title        TEXT NOT NULL DEFAULT '',
            doc          TEXT NOT NULL DEFAULT '',
            format       TEXT NOT NULL DEFAULT 'mxgraph',
            -- A standalone SVG the gallery can draw without mounting an editor. Derived by
            -- whatever edits the diagram, not here.
            thumbnail    TEXT NOT NULL DEFAULT '',
            -- JSON array, same as `notes.tags`.
            tags         TEXT NOT NULL DEFAULT '[]',
            pinned       INTEGER NOT NULL DEFAULT 0,
            -- Vertices plus edges. Derived on every write of `doc`; see `diagram_queries::derive`.
            shape_count  INTEGER NOT NULL DEFAULT 0,
            -- Where this diagram came from, when it came from a working tree rather than from the
            -- gallery: the project it belongs to and the repo-relative file it mirrors. Both empty
            -- for a diagram created in the app, which is every diagram that existed before this
            -- pair, and the emptiness is what keeps them behaving exactly as they did.
            --
            -- A non-empty `origin_path` makes the row a *bridge*: `doc` is re-read from that file
            -- whenever it is opened, and every save writes the file back. The project is named by
            -- id rather than by path so moving the checkout does not break the link; a project that
            -- has since been removed leaves the diagram readable and simply stops syncing.
            origin_project_id TEXT NOT NULL DEFAULT '',
            origin_path  TEXT NOT NULL DEFAULT '',
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_diagrams_workspace
            ON diagrams (workspace_id, sort_order);
        CREATE INDEX IF NOT EXISTS idx_diagrams_folder ON diagrams (folder_id, sort_order);
        -- `idx_diagrams_origin` is deliberately **not** here, and the reason is the one thing this
        -- batch cannot do: on a database that already has `diagrams`, `CREATE TABLE IF NOT EXISTS`
        -- is a no-op, so the origin columns above do not exist yet — they arrive from
        -- `add_repo_origin_to_diagrams`, which runs after this batch. An index over them here takes
        -- the launch down on every upgraded install, which is precisely the shape of the crash
        -- `migrate_note_folders_to_books` exists to explain. The index is created there instead,
        -- for fresh and upgraded databases alike.

        -- A diagram skeleton the user starts from.
        --
        -- The same design as `note_templates`, including the part that matters most: the templates
        -- that ship with the app are seeded into a workspace as **ordinary rows**, once, the first
        -- time it is opened. From then on a shipped template is a row like any other — it can be
        -- renamed, edited or deleted, and deleting it makes it stay deleted. The alternative, a
        -- read-only built-in list drawn above the user's own, gives you two kinds of template that
        -- behave differently in a picker where they sit side by side.
        --
        -- `doc` and `format` mirror `diagrams`, so applying a template is a copy rather than a
        -- conversion — and so a template written by an older editor keeps working.
        CREATE TABLE IF NOT EXISTS diagram_templates (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            description  TEXT NOT NULL DEFAULT '',
            -- A lucide icon name, so a template is recognisable in the picker before it is read.
            icon         TEXT NOT NULL DEFAULT 'workflow',
            doc          TEXT NOT NULL DEFAULT '',
            format       TEXT NOT NULL DEFAULT 'mxgraph',
            -- Applied to every diagram made from it, so a template carries its filing as well as
            -- its shape. JSON array, same as `diagrams.tags`.
            tags         TEXT NOT NULL DEFAULT '[]',
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_diagram_templates_workspace
            ON diagram_templates (workspace_id, sort_order);

        -- ---------------- The keyring ("Llavero") ----------------
        --
        -- CodeFlow's own password manager. Read `keyvault/crypto.rs` before changing anything here;
        -- the key hierarchy is stated there and these columns are its storage.
        --
        -- **No foreign key to `workspaces`, anywhere in these five tables.** That is the single most
        -- important decision in this block. Items may be *filed* under a workspace — `workspace_id`
        -- is a plain string where `''` means "everywhere" — but a cascade would mean a password
        -- disappearing as a side effect of tidying up a workspace, and there is no version of that
        -- which is acceptable in a vault. `queries::rehome_global_rows` moves a deleted workspace's
        -- items back to global instead.

        -- Exactly one row, `id = 'vault'`: the wrapped data key and the parameters needed to unwrap
        -- it.
        --
        -- Nothing here can verify a password by comparison. A wrong password fails the GCM tag on
        -- `dek_wrapped`, and that failure *is* the check — so a copy of this file gives an attacker
        -- no way to test guesses faster than by running Argon2 at the cost recorded below. (Contrast
        -- `backup_cmd::backup_passphrase_matches`, which compares a stored string. Not that.)
        CREATE TABLE IF NOT EXISTS vault_meta (
            id             TEXT PRIMARY KEY,
            kdf            TEXT NOT NULL DEFAULT 'argon2id',
            -- Recorded rather than assumed, exactly as the backup header records them, so raising
            -- the cost later cannot strand a vault created today.
            kdf_memory_kib INTEGER NOT NULL,
            kdf_iterations INTEGER NOT NULL,
            kdf_lanes      INTEGER NOT NULL,
            kdf_salt       TEXT NOT NULL,
            dek_nonce      TEXT NOT NULL,
            dek_wrapped    TEXT NOT NULL,
            -- Minutes of inactivity before the vault locks itself. 0 is off, which is a setting a
            -- desktop user is entitled to.
            autolock_minutes INTEGER NOT NULL DEFAULT 15,
            created_at     TEXT NOT NULL,
            updated_at     TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS vault_folders (
            id           TEXT PRIMARY KEY,
            parent_id    TEXT REFERENCES vault_folders(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            color        TEXT NOT NULL DEFAULT '',
            -- `''` is everywhere. See the block comment above for why this is not a foreign key.
            workspace_id TEXT NOT NULL DEFAULT '',
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_vault_folders_tree
            ON vault_folders (parent_id, sort_order);

        -- One entry.
        --
        -- The columns above `secret_*` are deliberately in the clear, and that is a decision rather
        -- than an oversight: a *locked* vault still has to be able to say what is in it. A title
        -- that needed the key to render would turn the list into a wall of bullets, and the user
        -- would have to unlock to find out whether the thing they are looking for is even here.
        -- What is secret is the payload, and only the payload.
        CREATE TABLE IF NOT EXISTS vault_items (
            id          TEXT PRIMARY KEY,
            folder_id   TEXT REFERENCES vault_folders(id) ON DELETE SET NULL,
            -- login | card | note | identity | key | file
            kind        TEXT NOT NULL DEFAULT 'login',
            title       TEXT NOT NULL DEFAULT '',
            -- The account line under the title — a username, the last four of a card. Not a secret.
            subtitle    TEXT NOT NULL DEFAULT '',
            site        TEXT NOT NULL DEFAULT '',
            tags        TEXT NOT NULL DEFAULT '[]',
            favorite    INTEGER NOT NULL DEFAULT 0,
            workspace_id TEXT NOT NULL DEFAULT '',
            -- Everything secret, as one AES-256-GCM ciphertext over a JSON object.
            --
            -- One blob rather than a column per field, for two reasons. The shape differs per
            -- `kind`, so columns would be mostly NULL; and a schema that named the fields would
            -- leak which ones an entry *has* — that a login carries a TOTP secret, that an identity
            -- carries a passport number — to anyone reading the file without the key.
            secret_nonce TEXT NOT NULL DEFAULT '',
            secret_blob  TEXT NOT NULL DEFAULT '',
            sort_order  INTEGER NOT NULL DEFAULT 0,
            created_at  TEXT NOT NULL,
            updated_at  TEXT NOT NULL,
            -- Set when the entry is deleted, so a mis-click is recoverable from the trash. The row
            -- is only really gone when it is purged.
            deleted_at  TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_vault_items_folder
            ON vault_items (folder_id, sort_order);
        CREATE INDEX IF NOT EXISTS idx_vault_items_live
            ON vault_items (deleted_at, updated_at DESC);

        -- Attachments: a photo of a document, a `.pem`, a recovery-codes PDF.
        --
        -- In a table rather than as files on disk, and the reason is `backup::snapshot`: it copies
        -- tables and knows nothing about files, so an attachment on disk would be the one thing a
        -- restore silently lost. The cost is that the row holds base64 of ciphertext — about 1.37×
        -- the file — which is why `keyvault_cmd` caps the size.
        --
        -- `size_bytes` is the *plaintext* length, so the list can say "2.4 MB" while locked.
        CREATE TABLE IF NOT EXISTS vault_blobs (
            id         TEXT PRIMARY KEY,
            item_id    TEXT NOT NULL REFERENCES vault_items(id) ON DELETE CASCADE,
            name       TEXT NOT NULL,
            mime       TEXT NOT NULL DEFAULT 'application/octet-stream',
            size_bytes INTEGER NOT NULL DEFAULT 0,
            nonce      TEXT NOT NULL,
            data       TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_vault_blobs_item ON vault_blobs (item_id);

        -- An append-only record of what was opened and when.
        --
        -- Not a security control on its own — anyone who can edit the database can edit this. It is
        -- the answer to "did I copy that password on the laptop last Tuesday", which is a question
        -- people actually ask after an incident.
        CREATE TABLE IF NOT EXISTS vault_audit (
            id        TEXT PRIMARY KEY,
            item_id   TEXT NOT NULL DEFAULT '',
            -- unlock | lock | reveal | copy | create | update | delete | restore | purge
            action    TEXT NOT NULL,
            at        TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_vault_audit_time ON vault_audit (at DESC);

        -- A phone or tablet that has been paired with the remote-control server.
        --
        -- Deliberately NOT scoped to a workspace: pairing is a property of this *install* — the
        -- device drives the whole app, and the workspace it happens to be looking at is a thing it
        -- chooses per request, exactly as the desktop window does.
        --
        -- **`token_hash`, never the token.** The token is minted once, shown once to the device
        -- that is pairing, and never recoverable afterwards — what stays here is a SHA-256 of it,
        -- so a copy of `codeflow.db` (a backup, a synced folder, a stolen laptop) does not hand
        -- anybody a working credential. Verification hashes the presented bearer and compares, so
        -- losing a device means revoking a row rather than rotating anything.
        --
        -- Not in the OS keychain, which is where `secrets.rs` puts everything else, and the
        -- difference is what the secret is *for*: a keychain entry holds a credential this app
        -- presents to somebody else (a PAT, a database password) and must be able to read back. A
        -- hash is not a credential and is never read back — only compared — so the keychain would
        -- buy nothing and cost a round trip per request on the hot path.
        --
        -- Revoked rows are kept rather than deleted so the settings screen can still say which
        -- device was cut off and when, instead of silently forgetting it existed.
        CREATE TABLE IF NOT EXISTS remote_devices (
            id           TEXT PRIMARY KEY,
            -- What the device called itself when it paired ("iPhone de Sebastián"). Free text from
            -- the device, so it is display-only and never trusted for anything.
            name         TEXT NOT NULL DEFAULT '',
            token_hash   TEXT NOT NULL,
            created_at   TEXT NOT NULL,
            last_seen_at TEXT,
            revoked      INTEGER NOT NULL DEFAULT 0
        );
        -- Every authenticated request is a lookup by hash, and it is the only lookup there is.
        CREATE UNIQUE INDEX IF NOT EXISTS idx_remote_devices_token
            ON remote_devices (token_hash);

        -- What paired devices did on this machine: one row per act worth telling the person at the
        -- desk about (`remotectl::dispatch::announce_for`) — a commit, a push, a gate answered —
        -- and never a read or a keystroke. The notification centre says the same thing as it
        -- happens, but it is session state; this is what is left to read the next morning.
        --
        -- The device's name is copied in rather than joined: a device forgotten since must still
        -- be named by the rows it left. Trimmed to the newest few hundred on every insert
        -- (`remotectl::activity`), so it is a log and never a growing table.
        CREATE TABLE IF NOT EXISTS remote_activity (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id   TEXT NOT NULL,
            device_name TEXT NOT NULL DEFAULT '',
            -- The `remote.action.*` key, rendered by the desk in its own language.
            action      TEXT NOT NULL,
            -- `ok`, `error` (it ran and failed) or `refused` (a read-only device asked to write).
            status      TEXT NOT NULL DEFAULT 'ok',
            -- What it was about, when the call named something short enough to show: a repository.
            detail      TEXT NOT NULL DEFAULT '',
            created_at  TEXT NOT NULL
        );

        -- ── Services ────────────────────────────────────────────────────────────────────────
        --
        -- A named runnable and a group of them, for the case one terminal cannot hold: two
        -- containers, two backends and two frontends brought up in the right order, every morning.
        --
        -- **Scoped to the workspace, not to a repository**, and that is the whole design. The thing
        -- being started is a *system*, and a system spans repositories — the frontend is one
        -- checkout and the API another. A service filed under a repository could not name the
        -- backend it waits for.
        --
        -- There is no `pid`, no `status` and no `session_id` column here, deliberately: what is
        -- running is a fact about this process, not about the database, and a row claiming a pid
        -- that died with the last launch is worse than no row at all. The live state lives in the
        -- terminal registry, keyed by the session the service was started into.
        CREATE TABLE IF NOT EXISTS service_groups (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS services (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            -- Ungrouped services are legal and common — one `docker compose up` on its own is a
            -- service. `ON DELETE SET NULL` so deleting a group keeps its services rather than
            -- taking the user's definitions with it.
            group_id     TEXT REFERENCES service_groups(id) ON DELETE SET NULL,
            name         TEXT NOT NULL,
            -- shell | script | compose. Decides how `command` is built, not what it can do: all
            -- three end up as one line typed into a pty.
            kind         TEXT NOT NULL DEFAULT 'shell',
            -- Where it runs. A project id when the directory is a repository in this workspace,
            -- which is what lets the definition survive the folder being moved; `cwd` is then
            -- relative to it. With no project, `cwd` is absolute.
            project_id   TEXT REFERENCES projects(id) ON DELETE SET NULL,
            cwd          TEXT NOT NULL DEFAULT '',
            command      TEXT NOT NULL DEFAULT '',
            -- JSON object. Values may be `{"vault":"<entry id>"}` rather than a literal, so a
            -- secret stays in the keyring and never becomes a row in this table.
            env          TEXT NOT NULL DEFAULT '{}',
            -- JSON array of numbers the user pinned by hand. Optional: what a service listens on
            -- is discovered from its process tree (see `detected_ports`), so this only exists for
            -- the case discovery cannot see — a port published by something outside the tree.
            ports        TEXT NOT NULL DEFAULT '[]',
            -- What "it is up" means: auto | port | log | http | exit | none. `auto` watches the
            -- process tree for a listening port. Without a gate, `depends_on` is a lie — starting the
            -- API the instant the database *process* exists is the failure this is here to prevent.
            ready_kind   TEXT NOT NULL DEFAULT 'auto',
            -- The port number, the pattern to look for, or the URL — whichever `ready_kind` needs.
            ready_value  TEXT NOT NULL DEFAULT '',
            -- JSON array of service ids in this workspace. A cycle is refused on save, naming the
            -- services involved.
            depends_on   TEXT NOT NULL DEFAULT '[]',
            -- Off by default and capped when on: a service that restarts itself in a loop is a fan
            -- at full speed and a flat battery.
            autorestart  INTEGER NOT NULL DEFAULT 0,
            color        TEXT NOT NULL DEFAULT '',
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL,
            -- JSON array of the ports the service was last *seen* listening on, written by the
            -- supervisor. A fact about the last run rather than a setting, kept so the next run's
            -- `auto` gate knows a port is coming — see `services::supervisor`.
            detected_ports TEXT NOT NULL DEFAULT '[]'
        );
        CREATE INDEX IF NOT EXISTS idx_services_workspace
            ON services (workspace_id, sort_order);

        -- ── Chat ────────────────────────────────────────────────────────────────────────────
        --
        -- The `chat` workspace: a full-window conversation surface, one flat list of threads,
        -- deliberately unlike the AI panel's per-repository chat that `activity_log` backs.
        --
        -- Two decisions separate these two tables from `activity_log` + `conversation_titles`,
        -- and both are the reason a new pair of tables exists rather than more columns on the
        -- old one.
        --
        -- **A conversation is a row.** In the old model a "conversation" was a `GROUP BY
        -- session_id` over turns, which is why a title needed a whole second table keyed by a
        -- string the engine handed us. Anything a conversation *has* — a provider, a model, a
        -- pin, an archive flag, the parent it was branched from — had nowhere to live. Here the
        -- thread is the row and the engine's session id is one nullable column on it, which is
        -- also the honest shape: not every CLI resumes by id, and one of them (cline) cannot
        -- resume at all, so the session id is a cache and never the identity.
        --
        -- **A message is a row.** `activity_log` stores a (question, answer) pair per row, which
        -- is fine for a transcript nobody edits and impossible for one where a user may edit
        -- their own message, regenerate an answer, or branch from a point in the middle. All
        -- three need to address one message by id, and a pair row has no id for half of itself.
        -- Folders for the chat sidebar. Global, like the conversation list itself: a chat is
        -- filed by what it is about, not by which workspace happened to be open when it started,
        -- and a group that vanished on a workspace switch would be a folder nobody trusts.
        --
        -- Deliberately NOT a workspace-scoped table, and deliberately with no `scope` column —
        -- there is no second answer to give. See the `chat_conversations` block below.
        CREATE TABLE IF NOT EXISTS chat_groups (
            id          TEXT PRIMARY KEY,
            name        TEXT NOT NULL,
            color       TEXT NOT NULL DEFAULT '',
            sort_order  INTEGER NOT NULL DEFAULT 0,
            collapsed   INTEGER NOT NULL DEFAULT 0,
            -- Pinned and archived, the same two shelves a conversation has. Timestamps rather than
            -- flags, for the same reason as there: "when did this get put away" is worth keeping
            -- and costs nothing, and NULL is an unambiguous "no".
            pinned_at   TEXT,
            archived_at TEXT,
            -- Standing instructions for every conversation filed here — what a "project" means in
            -- this app. Appended to the base system prompt rather than replacing it: the base one
            -- is what tells a repo-less engine it has no repository and must not write files, and a
            -- user writing "answer in English" has not asked to have that lifted.
            --
            -- Resolved at send time from this row, never copied onto the conversation. Editing a
            -- project's instructions therefore changes what its existing chats are told on their
            -- next turn, which is the behaviour the word "instructions" implies; a snapshot taken
            -- at creation would leave every older chat running on a version the user can see on
            -- screen and cannot affect.
            instructions TEXT NOT NULL DEFAULT '',
            created_at  TEXT NOT NULL
        );

        -- Every message the user wrote while a turn ran and that was offered to it (`steer.rs`),
        -- by the id the queue gave it: written before the engine is handed it, and moved forward as
        -- it is handed over and confirmed. The in-memory mailbox is lost with the process; this is
        -- what lets a later session still know the instruction.
        CREATE TABLE IF NOT EXISTS steer_ledger (
            id              TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL,
            run_id          TEXT NOT NULL,
            text            TEXT NOT NULL,
            state           TEXT NOT NULL,
            created_at      TEXT NOT NULL,
            updated_at      TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_steer_ledger_conversation ON steer_ledger (conversation_id, created_at);

        CREATE TABLE IF NOT EXISTS chat_conversations (
            id            TEXT PRIMARY KEY,
            -- The conversation is *stamped* with a workspace and not filtered by one. The sidebar
            -- is flat and global on purpose (ChatGPT's shape, and the point of the feature is a
            -- chat about nothing in particular), so this column exists for the two things that do
            -- need it: the backup grouping in `backup::snapshot`, and the run-isolation stamp
            -- every AI run in this app carries.
            workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            -- NULLABLE, and `ON DELETE SET NULL` rather than CASCADE. Both halves are load-bearing
            -- and neither matches `activity_log`, where the project is mandatory and takes the
            -- turns with it.
            --
            -- Nullable because a chat bound to no repository is now the *default* case: the
            -- feature exists so that "how do I phrase this migration note" does not require
            -- opening a checkout first. A repo-bound conversation keeps today's behaviour (a
            -- lease on the working copy, edits allowed); an unbound one runs read-only in a
            -- scratch directory the app owns.
            --
            -- SET NULL because deleting a project must *orphan* its chats, not shred them.
            -- Removing a repository from the sidebar is housekeeping — the folder may not even be
            -- gone from disk — and a user who does it has not asked to lose the reasoning that
            -- happened around it. The orphaned thread keeps every message and simply stops being
            -- able to run against a working copy, which is a state the UI already has to render
            -- (it is what every repo-less conversation looks like).
            project_id    TEXT REFERENCES projects(id) ON DELETE SET NULL,
            -- Empty until the first user message names it. See
            -- `chat_queries::autotitle_from_first_message`: naming the thread up front would mean
            -- either a modal before the first word or a permanent "New chat" in the sidebar.
            title         TEXT NOT NULL DEFAULT '',
            provider      TEXT NOT NULL,
            model         TEXT NOT NULL DEFAULT '',
            system_prompt TEXT NOT NULL DEFAULT '',
            -- How hard the model is asked to think, on `ai::effort`'s four-step scale, or empty
            -- for "leave the CLI's own default alone". Empty is not the same as 'medium': a user
            -- who set `model_reasoning_effort = "max"` in ~/.codex/config.toml has already said
            -- what they want, and sending a level on every turn would silently overrule them.
            effort        TEXT NOT NULL DEFAULT '',
            -- Which compression style the answers come back in, or empty for none. See
            -- `crate::caveman`: it is a prompt, not a flag, so unlike `effort` every engine
            -- honours it and no engine has to support anything.
            caveman_level TEXT NOT NULL DEFAULT '',
            -- JSON object of MCP servers switched on or off in this thread, by server name; empty
            -- for none, i.e. every server at its engine's default. See `crate::chat_mcp`.
            mcp_overrides TEXT NOT NULL DEFAULT '',
            -- Which folder this thread is filed under, or NULL for the ungrouped list at the top.
            --
            -- ON DELETE SET NULL, and that is the whole design of deleting a group: removing a
            -- folder must never remove what is in it. The same mistake one level up — a CASCADE on
            -- `workspace_id` — silently shredded conversations when a workspace was tidied away,
            -- and it is not a mistake worth making twice on a column the user reaches far more
            -- often. Deleting a group returns its chats to the ungrouped list, where they are still
            -- there to be found.
            group_id      TEXT REFERENCES chat_groups(id) ON DELETE SET NULL,
            -- Whether an answer landed here that the user has not looked at yet.
            --
            -- A stored flag and not something derived from `updated_at`, because the two questions
            -- are different: renaming a thread, pinning it or filing it all bump `updated_at`, and
            -- none of them is an unread reply. Set when an assistant turn is persisted, cleared
            -- when the conversation is opened.
            unread        INTEGER NOT NULL DEFAULT 0,
            -- What the earlier turns of this thread were compacted down to, and how far the
            -- compaction reached. Empty and NULL on a thread nobody has compacted, which is most
            -- of them.
            --
            -- Two columns rather than one, because a summary with no turn number cannot be used:
            -- replaying it means "this stands in for turns 1..N, and here are the turns after N
            -- verbatim", and without N there is no way to know which messages it already covers —
            -- the engine would be handed the summary *and* everything it summarised.
            --
            -- The text is the model's, produced by `chat_compact`, and it is shown to the user in
            -- the transcript. It must be, for the same reason the replay cost is on the buttons
            -- that cause one: this is the only copy of what the engine will be told the earlier
            -- half of the conversation said, and a summary nobody can read is a context nobody can
            -- check.
            compacted_summary TEXT NOT NULL DEFAULT '',
            compacted_through_turn INTEGER,
            -- How many tokens the engine said it read on the most recent turn — its own
            -- `input_tokens` plus whatever it served from cache — or NULL before any turn has
            -- reported.
            --
            -- **Measured, never computed.** This is the same rule `ai_usage` follows: the number
            -- comes out of the CLI's own result event and nothing here derives it from character
            -- counts. That matters because it is what the context meter shows, and an estimate
            -- drawn as a gauge is a number people plan around — a thread that reads "62% full" had
            -- better be 62% full. Where no turn has reported, the frontend says so and estimates
            -- out loud instead of quietly filling this in.
            --
            -- The most recent turn only, not a history: what the meter answers is "how much is in
            -- front of the model *now*", and every earlier turn's figure is a smaller version of
            -- the same conversation. `ai_usage` is where spend over time is kept.
            context_tokens INTEGER,
            -- Whatever this engine calls the session these turns can be continued under — a Claude
            -- session uuid, an `agy-last` sentinel, nothing at all for an engine that cannot
            -- resume. A cache for the next `--resume`, never an identity: see the block comment.
            engine_session_id TEXT,
            -- Timestamps rather than booleans, for the reason `vault_items.deleted_at` is one:
            -- "not pinned" then has exactly one spelling (NULL) instead of two that can disagree,
            -- and the moment is recorded for free in case the sidebar ever wants to sort by it.
            -- It does not today — see `chat_queries::list_conversations`, which keeps one order
            -- inside both groups.
            pinned_at     TEXT,
            archived_at   TEXT,
            -- Where this thread was forked from, and at which turn. SET NULL because the parent
            -- being deleted must not take the fork with it — the fork is a conversation in its own
            -- right the moment it has a turn of its own, and the link is provenance, not ownership.
            --
            -- Branching cannot rewind a CLI session; a fork is "fresh session, replay the prefix",
            -- which is why the turn number matters here at all — it is the length of the prefix.
            parent_conversation_id TEXT REFERENCES chat_conversations(id) ON DELETE SET NULL,
            branched_at_turn INTEGER,
            -- Set on a thread moved here from the assistant panel's repository chat
            -- (`chat_queries::move_from_panel`): when, and the last turn it brought with it — the
            -- transcript says so right under that turn. NULL on every thread that started here.
            moved_at      TEXT,
            moved_through_turn INTEGER,
            -- JSON array of the turns the engine's context starts again at — the `/clear`s a thread
            -- moved from the assistant brought with it (`chat_queries::move_from_panel`). Nothing
            -- before the last one is replayed, and the transcript draws each. Empty for none.
            context_resets TEXT NOT NULL DEFAULT '',
            -- JSON object for a thread started from another with "continuar en un hilo nuevo": that
            -- thread's id, title and engine as they were, how many turns the summary covers, and
            -- the summary itself — which is all this thread's engine knows of it. Text only, frozen
            -- (see `models::Continuation`). Empty on every other thread.
            continued_from TEXT NOT NULL DEFAULT '',
            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL
        );

        -- One message. See the block comment above for why this is not a (question, answer) pair.
        CREATE TABLE IF NOT EXISTS chat_messages (
            id            TEXT PRIMARY KEY,
            -- CASCADE here and only here: a message outside a conversation has no surface to be
            -- read from, so orphaning one is only a way to grow the file forever.
            conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
            -- Monotonic within the conversation, and the user message and the assistant reply of
            -- one exchange share a number. That is what makes "branch at turn N" expressible
            -- without a second ordering column, and what `chat_queries::next_turn` computes.
            turn          INTEGER NOT NULL,
            -- 'user' | 'assistant'.
            role          TEXT NOT NULL,
            content       TEXT NOT NULL,
            -- Stamped per message rather than read off the conversation, because a conversation
            -- can change provider or model mid-thread and a transcript that relabels its own past
            -- answers is lying about which model wrote them.
            provider      TEXT,
            model         TEXT,
            engine_version TEXT,
            response_time_ms INTEGER,
            is_error      INTEGER NOT NULL DEFAULT 0,
            is_cancelled  INTEGER NOT NULL DEFAULT 0,
            -- The run's captured output lines, as a JSON array of `{stream, line}`. Kept because
            -- "what did it actually do" is the question a finished agent turn most often raises,
            -- and it is unanswerable after a restart without this.
            --
            -- It is also, by a wide margin, the largest column in this schema — roughly 600 KB for
            -- a turn with real tool use. `chat_queries::list_messages` therefore takes a
            -- `with_trace` flag and selects a literal NULL in its place when false, rather than
            -- reading the column and dropping it: a thirty-turn conversation would otherwise push
            -- ~18 MB across the IPC boundary to render a transcript that shows none of it.
            trace         TEXT,
            -- Relative paths of the files this turn wrote into the conversation's working
            -- directory, as a JSON array. Null for almost every message; see `ChatMessageRow`.
            outputs       TEXT,
            created_at    TEXT NOT NULL
        );

        -- The sidebar's order, for the one query it runs.
        CREATE INDEX IF NOT EXISTS idx_chat_conversations_updated
            ON chat_conversations(updated_at DESC);
        -- The transcript's order, and the covering index for `next_turn`'s MAX.
        CREATE INDEX IF NOT EXISTS idx_chat_messages_conversation
            ON chat_messages(conversation_id, turn);
        "#,
    )?;

    migrate_api_tables_finish(conn)?;
    ensure_globals_environment(conn)?;

    migrate_review_contexts_to_workspace(conn)?;
    migrate_md_files_into_contexts(conn)?;
    migrate_review_standards_into_prompts(conn)?;
    backfill_workspace_prompts(conn)?;
    drop_legacy_installed_skills(conn)?;
    add_session_id_to_activity_log(conn)?;
    add_response_time_to_activity_log(conn)?;
    add_is_error_to_activity_log(conn)?;
    add_engine_session_id_to_activity_log(conn)?;
    add_trace_to_activity_log(conn)?;
    add_engine_meta_to_activity_log(conn)?;
    add_custom_label_to_job_history(conn)?;
    add_github_columns_to_projects(conn)?;
    add_github_host_to_projects(conn)?;
    add_gitlab_columns_to_projects(conn)?;
    add_bitbucket_columns_to_projects(conn)?;
    add_enabled_to_workspace_skills(conn)?;
    add_provider_to_workspace_agents(conn)?;
    add_pinned_to_api_collections(conn)?;
    add_updated_at_to_folders_and_environments(conn)?;
    add_collection_id_to_tombstones(conn)?;
    add_project_url_to_shared_collections(conn)?;
    add_verification_to_story_batches(conn)?;
    add_prompt_snapshot_to_story_batches(conn)?;
    add_multi_repo_verification_to_story_batches(conn)?;
    add_question_answers_to_story_batches(conn)?;
    add_verification_to_story_drafts(conn)?;
    add_original_estimate_to_story_drafts(conn)?;
    add_board_provider_to_stories(conn)?;
    add_grouping_to_agent_tasks(conn)?;
    add_worktree_to_agent_tasks(conn)?;
    add_planning_to_agent_tasks(conn)?;
    add_board_state_to_story_drafts(conn)?;
    add_history_indexes(conn)?;
    add_grouping_to_agent_chains(conn)?;
    add_repos_to_agent_chains(conn)?;
    add_resume_at_to_agent_chains(conn)?;
    add_wiki_etag_to_doc_pages(conn)?;
    add_ai_usage(conn)?;
    add_group_name_to_db_connections(conn)?;
    add_scope_to_scoped_tables(conn)?;
    add_tab_to_workspace_terminals(conn)?;
    add_repo_origin_to_diagrams(conn)?;
    add_effort_to_chat_conversations(conn)?;
    add_app_to_diagram_folders(conn)?;
    add_outputs_to_chat_messages(conn)?;
    add_state_to_chat_groups(conn)?;
    add_groups_to_chat_conversations(conn)?;
    add_instructions_to_chat_groups(conn)?;
    add_unread_to_chat_conversations(conn)?;
    add_compaction_to_chat_conversations(conn)?;
    add_detected_ports_to_services(conn)?;
    add_env_files_to_services(conn)?;
    align_project_ado_org_with_connections(conn)?;
    // Before `file_loose_notes_into_a_book`, which reads the column: a trashed note whose book was
    // deleted has no book, and filing it would conjure a book into a workspace to hold the trash.
    add_trash_to_notes(conn)?;
    file_loose_notes_into_a_book(conn)?;
    move_ollama_settings_to_cline(conn)?;
    move_openai_settings_to_cline(conn)?;
    add_ai_accounts(conn)?;
    // After the API tables and `api_shared_collections` exist: the first run seeds trust from the
    // scripts already in them — see `api_trust::migrate`.
    super::api_trust::migrate(conn)?;
    // Only initial values are shared now; a current value that merely repeats its initial would
    // shadow a teammate's change to it — see `api_sync::split_current_values`.
    super::api_sync::migrate_variable_split(conn)?;
    add_mcp_registry(conn)?;
    add_move_to_chat_conversations(conn)?;
    add_context_resets(conn)?;
    add_continued_from_to_chat_conversations(conn)?;
    add_workspace_scope_to_chat_conversations(conn)?;
    add_panel_pauses(conn)?;
    add_hybrid_tables(conn)?;
    add_kind_to_chain_templates(conn)?;
    add_flow_tables(conn)?;
    add_flow_run_tables(conn)?;
    add_flow_waits(conn)?;
    add_trust_to_flows(conn)?;
    add_flow_shares(conn)?;
    add_flow_repo_links(conn)?;
    add_repo_origin_to_notes(conn)?;
    seed_manual_flow_order(conn)?;
    add_flow_run_days(conn)?;
    add_flow_templates(conn)?;
    rehash_flow_trust(conn)?;
    add_flow_tables_store(conn)?;
    add_custom_data_to_flow_runs(conn)?;
    add_flow_tests(conn)?;
    add_meeting_tables(conn)?;
    add_checkpoint_to_activity_log(conn)?;
    add_chat_turn_checkpoints(conn)?;
    add_notes_fts(conn)?;
    add_batch_to_agent_tasks(conn)?;
    add_context_to_activity_log(conn)?;
    add_ai_platform_tables(conn)?;
    add_ai_session_costs(conn)?;
    add_codi_memory(conn)?;
    add_codi_recollections(conn)?;
    add_reference_repos(conn)?;
    add_on_demand_to_review_contexts(conn)?;
    add_api_mocks(conn)?;
    add_source_to_db_history(conn)?;
    add_access_to_remote_devices(conn)?;
    add_notes_to_chat_messages(conn)?;
    add_usage_to_activity_log(conn)?;
    add_question_files_to_activity_log(conn)?;
    add_engine_compaction(conn)?;
    add_effort_to_agents(conn)?;
    add_identity_to_agents(conn)?;
    add_roster_to_meetings(conn)?;
    add_protection_to_api_environments(conn)?;
    // The assistant's chats: decisions, plans and switches (`chat_iteration`).
    crate::chat_iteration::migrate(conn)?;
    // «Relacionadas»: which notes follow or resemble which (`note_relations`).
    crate::note_relations::migrate(conn)?;
    allow_repo_only_review_runs(conn)?;
    keep_repo_chats_past_their_repository(conn)?;
    // Rows shared with some workspaces rather than all (`scope = 'shared'`).
    super::scope_shares::migrate(conn)?;
    // «Equipo»: teams, their runs, items and channel (`team`).
    crate::team::migrate(conn)?;
    // The agent library, the local backlog and the decision log of the Agents view (`crew`).
    crate::crew::migrate(conn)?;
    // Tickets → code (boards::ticket_links): the ticket ↔ branch ↔ pull request record.
    crate::boards::ticket_links::migrate(conn)?;
    // Settings › Estadísticas: per-day usage counters (`usage_stats`).
    crate::usage_stats::migrate(conn)?;
    // Subchats: which assistant conversation was started under which (`chat_lineage`).
    crate::chat_lineage::migrate(conn)?;
    // Chat artifacts, versioned by name per workspace (`chat_refs::artifacts`).
    crate::chat_refs::migrate(conn)?;
    // Shared workspace chats: sessions, their worktrees and the last agreed state per file (`collab`).
    crate::collab::store::migrate(conn)?;
    crate::collab::team::migrate(conn)?;
    // Contenedores › Seguridad: the kept vulnerability scans of each image (`containers::scan`).
    crate::containers::scan::migrate(conn)?;
    // Contenedores › Catálogo de servicios: the provisioned stacks (`containers::marketplace`).
    crate::containers::marketplace::migrate(conn)?;
    // Contenedores › Entornos: one environment per branch (`containers::envs`).
    crate::containers::envs::store::migrate(conn)?;
    // Contenedores › Sandboxes: the workspaces' security policies (`containers::policy`), and the
    // agent sandboxes with their evidence (`containers::agent_sandbox::store`).
    crate::containers::policy::migrate(conn)?;
    crate::containers::agent_sandbox::store::migrate(conn)?;
    // «HDP»: the approvals of a repository's profile and architecture rules, and the checks'
    // baselines (`harness`).
    crate::harness::migrate(conn)?;
    // «Diseño»: designs and the proposals waiting for review (`design`).
    crate::design::migrate(conn)?;
    // «Estado del commit»: what was checked and what it found (`quality`).
    crate::quality::migrate(conn)?;
    crate::quality::store::sweep(conn)?;
    // «De la historia a la prueba»: a story's test cases and how each last ended (`story_tests`).
    crate::story_tests::migrate(conn)?;
    // «Hilo»: the links between things of different kinds (`links`). Last on purpose: it sweeps the
    // links whose end is gone, and for that it reads every table above.
    crate::links::migrate(conn)?;
    crate::messaging::store::migrate(conn)?;
    crate::observe::store::migrate(conn)?;
    // «Pósits»: the sticky notes' copy, so they travel with the backup (`postits`).
    crate::postits::migrate(conn)?;
    Ok(())
}

/// What a workspace chat's turn carried besides its text — «Contexto usado», the engine's usage
/// report, the folders with no restore point — as one JSON object (`chat_queries::TurnNotes`), so a
/// reloaded conversation shows what the live turn did. `NULL` for every turn that carried none.
/// A column of `chat_messages` rather than a table: it dies with the message and backup already
/// covers it.
pub(crate) fn add_notes_to_chat_messages(conn: &Connection) -> rusqlite::Result<()> {
    if !has_column(conn, "chat_messages", "notes")? {
        conn.execute_batch("ALTER TABLE chat_messages ADD COLUMN notes TEXT;")?;
    }
    Ok(())
}

/// What a repository chat turn spent, as the engine reported it (`ai::AiUsage` as JSON). `NULL` when
/// the engine said nothing, and for turns recorded before this was kept.
/// Where a turn records the engine's own compaction (`ai::EngineCompaction` as JSON): a repository
/// chat's turn in `activity_log`, a free chat's answer in `chat_messages`. NULL for every turn
/// before this was kept, and for every turn in which the engine did not compact.
pub(crate) fn add_engine_compaction(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "activity_log")? && !has_column(conn, "activity_log", "engine_compaction")? {
        conn.execute_batch("ALTER TABLE activity_log ADD COLUMN engine_compaction TEXT;")?;
    }
    if table_exists(conn, "chat_messages")? && !has_column(conn, "chat_messages", "engine_compaction")? {
        conn.execute_batch("ALTER TABLE chat_messages ADD COLUMN engine_compaction TEXT;")?;
    }
    Ok(())
}

pub(crate) fn add_usage_to_activity_log(conn: &Connection) -> rusqlite::Result<()> {
    if !has_column(conn, "activity_log", "usage")? {
        conn.execute_batch("ALTER TABLE activity_log ADD COLUMN usage TEXT;")?;
    }
    Ok(())
}

/// What a repository chat question carried besides its text — its files and its skill — as JSON
/// `{"files": [{id, name, path, isImage}], "skill": "…"}`, so a reloaded conversation draws the same
/// chips under the question it drew live. `NULL` for questions that carried neither, and for turns
/// recorded before this was kept.
pub(crate) fn add_question_files_to_activity_log(conn: &Connection) -> rusqlite::Result<()> {
    if !has_column(conn, "activity_log", "question_files")? {
        conn.execute_batch("ALTER TABLE activity_log ADD COLUMN question_files TEXT;")?;
    }
    Ok(())
}

/// Who the user said was in a meeting: the saved voices ticked before transcribing, as a JSON array
/// of voice ids (`meeting_queries::MeetingRow::roster`). `'[]'` for every meeting before.
pub(crate) fn add_roster_to_meetings(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "meetings")? && !has_column(conn, "meetings", "roster")? {
        conn.execute_batch("ALTER TABLE meetings ADD COLUMN roster TEXT NOT NULL DEFAULT '[]';")?;
    }
    Ok(())
}

/// «Proteger» on an API environment: ask before a request that writes is sent with it active.
pub(crate) fn add_protection_to_api_environments(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "api_environments")? && !has_column(conn, "api_environments", "protected")? {
        conn.execute_batch("ALTER TABLE api_environments ADD COLUMN protected INTEGER NOT NULL DEFAULT 0;")?;
    }
    Ok(())
}

/// An agent's reasoning level (`low`…`max`, `''` the CLI's own default), set in the roster's
/// editor, and the copy each task takes when it is created — the same way it copies the agent's
/// provider and model, so editing the roster never rewrites a task that already ran.
pub(crate) fn add_effort_to_agents(conn: &Connection) -> rusqlite::Result<()> {
    for table in ["workspace_agents", "agent_tasks"] {
        if table_exists(conn, table)? && !has_column(conn, table, "effort")? {
            conn.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN effort TEXT NOT NULL DEFAULT '';"))?;
        }
    }
    Ok(())
}

/// What the roster's cards show and what a team member inherits: the agent's icon and colour, its
/// scope (whether it edits, which repositories, where it runs, how many at once), the models it
/// retries on, and which library template it came from. Every default reproduces what an agent was
/// before these existed — editing, every repository, headless, one at a time.
pub(crate) fn add_identity_to_agents(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "workspace_agents")? {
        return Ok(());
    }
    let columns: [(&str, &str); 14] = [
        ("icon", "TEXT NOT NULL DEFAULT ''"),
        ("color", "TEXT NOT NULL DEFAULT ''"),
        ("edits", "INTEGER NOT NULL DEFAULT 1"),
        ("repos", "TEXT NOT NULL DEFAULT '[]'"),
        ("run_in", "TEXT NOT NULL DEFAULT 'headless'"),
        ("max_parallel", "INTEGER NOT NULL DEFAULT 1"),
        ("model_ladder", "TEXT NOT NULL DEFAULT '[]'"),
        ("template_id", "TEXT NOT NULL DEFAULT ''"),
        ("template_version", "INTEGER NOT NULL DEFAULT 0"),
        ("overrides", "TEXT NOT NULL DEFAULT '[]'"),
        ("perms", "TEXT NOT NULL DEFAULT '[]'"),
        // The voice it speaks with in a call, as JSON; empty is «Automática».
        ("voice", "TEXT NOT NULL DEFAULT ''"),
        // The model it talks with in a call; empty follows the call's own choice.
        ("call_model", "TEXT NOT NULL DEFAULT ''"),
        // The face it has in a call, `<head>/<body>`; empty is «Automático».
        ("face", "TEXT NOT NULL DEFAULT ''"),
    ];
    for (name, definition) in columns {
        if !has_column(conn, "workspace_agents", name)? {
            conn.execute_batch(&format!("ALTER TABLE workspace_agents ADD COLUMN {name} {definition};"))?;
        }
    }
    Ok(())
}

/// What a paired device may do: `full` (everything the allowlist offers) or `read` (look, never
/// act — `remotectl::auth::Access`). Every device paired before this existed keeps what it had.
pub(crate) fn add_access_to_remote_devices(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "remote_devices")? && !has_column(conn, "remote_devices", "access")? {
        conn.execute_batch("ALTER TABLE remote_devices ADD COLUMN access TEXT NOT NULL DEFAULT 'full';")?;
    }
    Ok(())
}

/// Who ran a statement of the database history: `""` the user, `ai` a chat or an agent through
/// `db_read`/`db_write` (`agentcli::vault::db`) — so what a model queried is on record where the
/// user already looks.
pub(crate) fn add_source_to_db_history(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "db_query_history")? && !has_column(conn, "db_query_history", "source")? {
        conn.execute_batch("ALTER TABLE db_query_history ADD COLUMN source TEXT NOT NULL DEFAULT '';")?;
    }
    Ok(())
}

/// The API client's mock rules (`db::mock_queries`, `api::mock`), one JSON blob per collection.
/// Local to this machine on purpose: not a column of `api_collections`, so sync, export and backup
/// never carry a port or a «start with the services» flag to someone else's computer.
pub(crate) fn add_api_mocks(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS api_mocks (
            collection_id TEXT PRIMARY KEY REFERENCES api_collections(id) ON DELETE CASCADE,
            config        TEXT NOT NULL DEFAULT '{}',
            updated_at    TEXT NOT NULL
        );",
    )
}

/// Review memory for pull requests reached by link, with no clone on this machine.
///
/// A run used to need a project (`project_id NOT NULL`, a foreign key), so a review opened from a
/// PR link kept no memory at all: every re-review started from F-001, nothing was reconciled, and
/// nothing could reply "sigue presente" on the thread it opened. Runs are now keyed by the
/// repository itself — `repo_key`, the normalized `provider:host/owner/repo` every run's `meta`
/// already carried — with the project optional, so the day the repository is cloned and linked its
/// project's review finds the link-review runs of the same PR by that key and continues them.
///
/// SQLite cannot drop a NOT NULL constraint in place, so the table is rebuilt once: same rows,
/// `repo_key` backfilled from `meta`. A run whose project row is gone keeps its memory as a
/// repository-only run instead of failing the foreign key on the copy.
fn allow_repo_only_review_runs(conn: &Connection) -> rusqlite::Result<()> {
    if !has_column(conn, "review_runs", "repo_key")? {
        conn.execute_batch(
            "CREATE TABLE review_runs_v2 (
                id           TEXT PRIMARY KEY,
                project_id   TEXT REFERENCES projects(id) ON DELETE CASCADE,
                workspace_id TEXT NOT NULL,
                repo_key     TEXT NOT NULL DEFAULT '',
                pr_id        INTEGER NOT NULL,
                iter         INTEGER NOT NULL,
                level        TEXT NOT NULL,
                meta         TEXT NOT NULL DEFAULT '{}',
                review_md    TEXT NOT NULL,
                diff         TEXT NOT NULL DEFAULT '',
                findings     TEXT NOT NULL DEFAULT '[]',
                created_at   TEXT NOT NULL
            );
            INSERT INTO review_runs_v2
                (id, project_id, workspace_id, repo_key, pr_id, iter, level, meta, review_md, diff, findings, created_at)
            SELECT r.id,
                   CASE WHEN EXISTS (SELECT 1 FROM projects p WHERE p.id = r.project_id) THEN r.project_id END,
                   r.workspace_id,
                   LOWER(COALESCE(CASE WHEN json_valid(r.meta) THEN json_extract(r.meta, '$.repo_key') END, '')),
                   r.pr_id, r.iter, r.level, r.meta, r.review_md, r.diff, r.findings, r.created_at
            FROM review_runs r;
            DROP TABLE review_runs;
            ALTER TABLE review_runs_v2 RENAME TO review_runs;
            CREATE INDEX IF NOT EXISTS idx_review_runs_pr ON review_runs (project_id, pr_id, created_at);",
        )?;
    }
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_review_runs_repo ON review_runs (workspace_id, repo_key, pr_id, created_at);",
    )
}

/// The tables a repository chat lives in: its turns, its rename, its `/clear`s — keyed by the
/// project they were held in and stamped with that project's workspace.
pub(crate) const REPO_CHAT_TABLES: [&str; 3] = ["activity_log", "conversation_titles", "conversation_resets"];

/// A repository chat outlives its repository: it goes when its workspace does, or when the user
/// deletes it (user's call, 2026-11-24: "visibles hasta eliminar el workspace o el usuario los borre
/// manualmente").
///
/// The three tables were `project_id REFERENCES projects(id) ON DELETE CASCADE`, so removing a
/// repository from the sidebar shredded every conversation held in it. Now:
///
/// - **No foreign key on the project.** SQLite cannot drop one in place, so each table is rebuilt
///   once from its own stored definition — every column it gained since, whatever order — with that
///   one clause gone. `project_id` keeps its value: a removed repository's chats are still found by
///   it, and its name and folder are in `removed_projects`.
/// - **`workspace_id`, cascading from the workspace**, so deleting the workspace still takes them.
///   Filled by a trigger on insert from the project (the writers never had to say it), and moved
///   with the project by another when a repository changes workspace.
/// - **`removed_projects`**: what a repository was called and where it lived, written when the user
///   removes it (`queries::remove_project_keeping_chats`), so its chats can still be listed under its
///   name — and re-attached if the same folder is added back.
///
/// `queries::delete_project` — the internal one (a collaboration's session checkout, tests) — keeps
/// taking a project's chats with it, by deleting them itself.
fn keep_repo_chats_past_their_repository(conn: &Connection) -> rusqlite::Result<()> {
    const CASCADE: &str = "REFERENCES projects(id) ON DELETE CASCADE";
    for table in REPO_CHAT_TABLES {
        if !table_exists(conn, table)? {
            continue;
        }
        let sql: String = conn.query_row("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?1", [table], |row| row.get(0))?;
        if sql.contains(CASCADE) {
            let indexes: Vec<String> = {
                let mut statement = conn.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ?1 AND sql IS NOT NULL")?;
                let rows = statement.query_map([table], |row| row.get::<_, String>(0))?;
                rows.collect::<rusqlite::Result<_>>()?
            };
            let columns: Vec<String> = {
                let mut statement = conn.prepare(&format!("PRAGMA table_info({table})"))?;
                let rows = statement.query_map([], |row| row.get::<_, String>(1))?;
                rows.map(|name| name.map(|n| format!("\"{n}\""))).collect::<rusqlite::Result<_>>()?
            };
            let Some(open) = sql.find('(') else { continue };
            let staged = format!("{table}__kept");
            let list = columns.join(", ");
            conn.execute_batch(&format!(
                "DROP TABLE IF EXISTS {staged};
                 CREATE TABLE {staged} {};
                 INSERT INTO {staged} ({list}) SELECT {list} FROM {table};
                 DROP TABLE {table};
                 ALTER TABLE {staged} RENAME TO {table};",
                sql[open..].replace(CASCADE, "")
            ))?;
            for index in indexes {
                conn.execute_batch(&index)?;
            }
        }
        if !has_column(conn, table, "workspace_id")? {
            conn.execute_batch(&format!(
                "ALTER TABLE {table} ADD COLUMN workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE;
                 UPDATE {table} SET workspace_id = (SELECT p.workspace_id FROM projects p WHERE p.id = {table}.project_id);"
            ))?;
        }
        conn.execute_batch(&format!(
            "CREATE INDEX IF NOT EXISTS idx_{table}_workspace ON {table} (workspace_id);
             CREATE TRIGGER IF NOT EXISTS {table}_stamp_workspace AFTER INSERT ON {table}
                 WHEN NEW.workspace_id IS NULL
             BEGIN
                 UPDATE {table} SET workspace_id = (SELECT workspace_id FROM projects WHERE id = NEW.project_id) WHERE rowid = NEW.rowid;
             END;"
        ))?;
    }
    conn.execute_batch(
        "CREATE TRIGGER IF NOT EXISTS projects_carry_repo_chats AFTER UPDATE OF workspace_id ON projects
         BEGIN
             UPDATE activity_log SET workspace_id = NEW.workspace_id WHERE project_id = NEW.id;
             UPDATE conversation_titles SET workspace_id = NEW.workspace_id WHERE project_id = NEW.id;
             UPDATE conversation_resets SET workspace_id = NEW.workspace_id WHERE project_id = NEW.id;
         END;
         CREATE TABLE IF NOT EXISTS removed_projects (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            local_path   TEXT NOT NULL DEFAULT '',
            removed_at   TEXT NOT NULL
         );",
    )
}

/// A workspace context marked «a demanda» (`context::on_demand`): a chat lists it by name and the
/// model reads it when a question needs it, instead of every session opening with it whole. Off for
/// every context that existed before, so nothing a chat was told changes until the user says so.
fn add_on_demand_to_review_contexts(conn: &Connection) -> rusqlite::Result<()> {
    if !has_column(conn, "review_contexts", "on_demand")? {
        conn.execute_batch("ALTER TABLE review_contexts ADD COLUMN on_demand INTEGER NOT NULL DEFAULT 0;")?;
    }
    Ok(())
}

/// Repositorios de referencia (`crate::refrepos`): other code bases the app keeps a clone of so its
/// AI surfaces can search and map them — a team's template, a shared library, the service another
/// one calls. Global, like the user who keeps them: `all_workspaces`, or the workspaces in the join
/// table, say where each applies. The clone itself lives at `paths::reference_repos_dir()/<id>` and
/// is not a column — a restore on another machine clones it again into its own folder.
///
/// `auth` names the connected account a private clone authenticates with (`github:github.com`,
/// `azure:<org>`…), never the credential, which stays in the keychain.
fn add_reference_repos(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS reference_repos (
            id              TEXT PRIMARY KEY,
            name            TEXT NOT NULL,
            url             TEXT NOT NULL,
            branch          TEXT NOT NULL DEFAULT '',
            purpose         TEXT NOT NULL DEFAULT '',
            all_workspaces  INTEGER NOT NULL DEFAULT 1,
            local_only      INTEGER NOT NULL DEFAULT 0,
            enabled         INTEGER NOT NULL DEFAULT 1,
            auto_pull_hours INTEGER NOT NULL DEFAULT 24,
            auth            TEXT NOT NULL DEFAULT '',
            head            TEXT NOT NULL DEFAULT '',
            pulled_at       INTEGER,
            size_bytes      INTEGER NOT NULL DEFAULT 0,
            last_error      TEXT NOT NULL DEFAULT '',
            created_at      INTEGER NOT NULL,
            updated_at      INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS reference_repo_workspaces (
            repo_id      TEXT NOT NULL REFERENCES reference_repos(id) ON DELETE CASCADE,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            PRIMARY KEY (repo_id, workspace_id)
        );",
    )
}

/// The executable hash covers more node types since milestone 12 (`spec::EXECUTABLE_TYPES`): a flow
/// with a notebook, a shortcut or a container command now hashes differently from what was stored.
/// Recomputed once, and the trust each flow had — its stored hash was the trusted one, or it ran
/// nothing — is carried to the new hash, so nobody's working flow turns "unreviewed" over a
/// definition change. A template that carried trust (a non-empty `trusted_hash`) keeps it the same way.
pub(crate) fn rehash_flow_trust(conn: &Connection) -> rusqlite::Result<()> {
    // One pass per widening of `EXECUTABLE_TYPES`: each is marked done on its own, so a database
    // that already went through an earlier one still goes through the next.
    rehash_flow_trust_once(conn, "migration:flow-exec-hash-m12")?;
    rehash_flow_trust_once(conn, "migration:flow-exec-hash-until-prfix-reviewer-open")
}

fn rehash_flow_trust_once(conn: &Connection, marker: &str) -> rusqlite::Result<()> {
    if !table_exists(conn, "flows")? || !has_column(conn, "flows", "exec_hash")? {
        return Ok(());
    }
    let done: Option<String> = rusqlite::OptionalExtension::optional(conn.query_row("SELECT value FROM app_settings WHERE key = ?1", [marker], |row| row.get(0)))?;
    if done.is_some() {
        return Ok(());
    }
    let rows: Vec<(String, String, String, String)> = {
        let mut statement = conn.prepare("SELECT id, spec, exec_hash, trusted_hash FROM flows")?;
        let collected = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        collected
    };
    // A database with no flows yet has nothing hashed the old way — and every flow it gets will be
    // hashed the new way — so there is nothing to mark either (a fresh install keeps no setting).
    let templates_trusted: i64 = if table_exists(conn, "flow_templates")? {
        conn.query_row("SELECT COUNT(*) FROM flow_templates WHERE trusted_hash <> ''", [], |row| row.get(0))?
    } else {
        0
    };
    if rows.is_empty() && templates_trusted == 0 {
        return Ok(());
    }
    for (id, text, old_hash, trusted_hash) in rows {
        let Ok(parsed) = crate::flows::spec::parse(&text) else { continue };
        let new_hash = crate::flows::spec::executable_hash(&parsed);
        if new_hash == old_hash {
            continue;
        }
        let was_trusted = old_hash.is_empty() || (!trusted_hash.is_empty() && trusted_hash == old_hash);
        conn.execute(
            "UPDATE flows SET exec_hash = ?2, trusted_hash = CASE WHEN ?3 THEN ?2 ELSE trusted_hash END WHERE id = ?1",
            rusqlite::params![id, new_hash, was_trusted],
        )?;
    }
    if table_exists(conn, "flow_templates")? {
        let templates: Vec<(String, String)> = {
            let mut statement = conn.prepare("SELECT id, spec FROM flow_templates WHERE trusted_hash <> ''")?;
            let collected = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            collected
        };
        for (id, text) in templates {
            let Ok(parsed) = crate::flows::spec::parse(&text) else { continue };
            conn.execute("UPDATE flow_templates SET trusted_hash = ?2 WHERE id = ?1", rusqlite::params![id, crate::flows::spec::executable_hash(&parsed)])?;
        }
    }
    conn.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?1, '1')", [marker])?;
    Ok(())
}

/// Flujos' own tables (`flows::tables`, the «Tabla de Flujos» node): a table is a name in a workspace
/// (or global), its rows JSON documents keyed by a text key. Core data — it is what the user's flows
/// remember — so it travels with backups like the flows themselves.
pub(crate) fn add_flow_tables_store(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS flow_data_tables (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            columns      TEXT NOT NULL DEFAULT '[]',
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL,
            UNIQUE (workspace_id, name)
        );
        CREATE TABLE IF NOT EXISTS flow_data_rows (
            table_id   TEXT NOT NULL REFERENCES flow_data_tables(id) ON DELETE CASCADE,
            row_key    TEXT NOT NULL,
            data       TEXT NOT NULL,
            seq        INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (table_id, row_key)
        );
        CREATE INDEX IF NOT EXISTS flow_data_rows_seq ON flow_data_rows (table_id, seq);
        "#,
    )
}

/// What a run filed about itself with «Datos de la ejecución» — searchable in Ejecuciones.
pub(crate) fn add_custom_data_to_flow_runs(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "flow_runs")? || has_column(conn, "flow_runs", "custom_data")? {
        return Ok(());
    }
    conn.execute_batch("ALTER TABLE flow_runs ADD COLUMN custom_data TEXT NOT NULL DEFAULT '{}';")
}

/// A flow's tests: an input to start it with and what its output must hold (`flows::tests`).
pub(crate) fn add_flow_tests(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS flow_tests (
            id          TEXT PRIMARY KEY,
            flow_id     TEXT NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
            name        TEXT NOT NULL,
            input       TEXT NOT NULL DEFAULT '{}',
            node_id     TEXT NOT NULL DEFAULT '',
            expected    TEXT NOT NULL DEFAULT '{}',
            match_mode  TEXT NOT NULL DEFAULT 'contains',
            sort_order  INTEGER NOT NULL DEFAULT 0,
            last_status TEXT NOT NULL DEFAULT '',
            last_detail TEXT NOT NULL DEFAULT '',
            last_run_at TEXT NOT NULL DEFAULT '',
            created_at  TEXT NOT NULL,
            updated_at  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS flow_tests_flow ON flow_tests (flow_id, sort_order);
        "#,
    )
}

/// «Reuniones» (`crate::meetings`, `db::meeting_queries`): meetings recorded into notes, their lines
/// and speakers, a workspace's own AI recipes, the voices the user named — and the flag that makes a
/// book local-only. Authored content: it travels with the Notes switch of a backup (the audio does
/// not — it stays on the machine it was recorded on).
pub(crate) fn add_meeting_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS meetings (
            id               TEXT PRIMARY KEY,
            workspace_id     TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            note_id          TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
            kind             TEXT NOT NULL DEFAULT 'virtual',
            mode             TEXT NOT NULL DEFAULT 'balanced',
            transcriber      TEXT NOT NULL DEFAULT 'local',
            language         TEXT NOT NULL DEFAULT '',
            status           TEXT NOT NULL DEFAULT 'recording',
            stage            TEXT NOT NULL DEFAULT '',
            error            TEXT NOT NULL DEFAULT '',
            started_at       TEXT NOT NULL,
            ended_at         TEXT NOT NULL DEFAULT '',
            duration_ms      INTEGER NOT NULL DEFAULT 0,
            channels         TEXT NOT NULL DEFAULT '["mic"]',
            audio_file       TEXT NOT NULL DEFAULT '',
            audio_bytes      INTEGER NOT NULL DEFAULT 0,
            audio_expires_at TEXT NOT NULL DEFAULT '',
            speakers_hint    INTEGER NOT NULL DEFAULT 0,
            live_complete    INTEGER NOT NULL DEFAULT 0,
            created_at       TEXT NOT NULL,
            updated_at       TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_meetings_note ON meetings (note_id, started_at);
        CREATE INDEX IF NOT EXISTS idx_meetings_workspace ON meetings (workspace_id);
        CREATE TABLE IF NOT EXISTS meeting_speakers (
            meeting_id  TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
            key         TEXT NOT NULL,
            name        TEXT NOT NULL DEFAULT '',
            color       INTEGER NOT NULL DEFAULT 0,
            is_me       INTEGER NOT NULL DEFAULT 0,
            voice_id    TEXT NOT NULL DEFAULT '',
            embedding   BLOB,
            talk_ms     INTEGER NOT NULL DEFAULT 0,
            sort_order  INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (meeting_id, key)
        );
        CREATE TABLE IF NOT EXISTS meeting_lines (
            meeting_id  TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
            seq         INTEGER NOT NULL,
            channel     TEXT NOT NULL,
            speaker     TEXT NOT NULL,
            start_ms    INTEGER NOT NULL,
            end_ms      INTEGER NOT NULL,
            text        TEXT NOT NULL,
            pass        TEXT NOT NULL DEFAULT 'final',
            edited      INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (meeting_id, seq)
        );
        CREATE INDEX IF NOT EXISTS idx_meeting_lines_time ON meeting_lines (meeting_id, start_ms);
        CREATE TABLE IF NOT EXISTS meeting_recipes (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            prompt       TEXT NOT NULL,
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS voice_profiles (
            id          TEXT PRIMARY KEY,
            name        TEXT NOT NULL,
            is_me       INTEGER NOT NULL DEFAULT 0,
            embedding   BLOB NOT NULL,
            samples     INTEGER NOT NULL DEFAULT 1,
            model       TEXT NOT NULL,
            created_at  TEXT NOT NULL,
            updated_at  TEXT NOT NULL
        );
        "#,
    )?;
    if table_exists(conn, "note_books")? && !has_column(conn, "note_books", "local_only")? {
        conn.execute_batch("ALTER TABLE note_books ADD COLUMN local_only INTEGER NOT NULL DEFAULT 0;")?;
    }
    Ok(())
}

/// The user's own flow templates, beside the ones the app ships (`lib/flows/templates.ts`): a flow
/// saved as a starting point, offered in every workspace — a template is the person's library, not
/// one workspace's, so a row has no workspace and no scope.
///
/// `trusted_hash` carries the source flow's trust the way a duplicate does: the executable hash the
/// flow had when it was saved, if the user had trusted it, else empty. A flow made from the template
/// starts trusted only while it runs exactly that; anything else is reviewed first, like an import.
pub(crate) fn add_flow_templates(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS flow_templates (
            id           TEXT PRIMARY KEY,
            name         TEXT NOT NULL,
            description  TEXT NOT NULL DEFAULT '',
            icon         TEXT NOT NULL DEFAULT '',
            spec         TEXT NOT NULL,
            node_count   INTEGER NOT NULL DEFAULT 0,
            trusted_hash TEXT NOT NULL DEFAULT '',
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );
        "#,
    )
}

/// A count per flow and per local day of its finished executions — what Programación's weeks and
/// months are drawn from. The executions themselves are trimmed (`flows::runs::prune`: 100 per flow,
/// successes after 14 days, failures after 30), so a flow that runs every minute keeps less than two
/// hours of them; these counters are never trimmed, one row per flow per day it ran.
///
/// **Kept by a trigger, not by `finish_run`.** A run reaches its end on more than one path — its task
/// finishing, a parked run decided or expired (`flows::waits`), `mark_interrupted` at launch — and a
/// counter one of them forgets is wrong for good. The trigger counts the step out of `running` or
/// `waiting`, once, whichever path takes it. The day is the local one (`'localtime'`), the day the
/// person saw it run.
///
/// Seeded once, from the executions still kept; what was trimmed before this existed is gone.
pub(crate) fn add_flow_run_days(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "flow_runs")? {
        return Ok(());
    }
    let seed = !table_exists(conn, "flow_run_days")?;
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS flow_run_days (
            flow_id  TEXT NOT NULL,
            day      TEXT NOT NULL,
            success  INTEGER NOT NULL DEFAULT 0,
            error    INTEGER NOT NULL DEFAULT 0,
            canceled INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (flow_id, day)
        );
        CREATE INDEX IF NOT EXISTS idx_flow_run_days_day ON flow_run_days (day);
        CREATE TRIGGER IF NOT EXISTS flow_run_days_count
        AFTER UPDATE OF status ON flow_runs
        WHEN OLD.status IN ('running', 'waiting') AND NEW.status NOT IN ('running', 'waiting')
        BEGIN
            INSERT INTO flow_run_days (flow_id, day, success, error, canceled)
            VALUES (NEW.flow_id, date(NEW.started_at, 'localtime'),
                    NEW.status = 'success', NEW.status = 'error', NEW.status NOT IN ('success', 'error'))
            ON CONFLICT (flow_id, day) DO UPDATE SET
                success = success + excluded.success,
                error = error + excluded.error,
                canceled = canceled + excluded.canceled;
        END;
        "#,
    )?;
    if seed {
        conn.execute_batch(
            "INSERT INTO flow_run_days (flow_id, day, success, error, canceled)
             SELECT flow_id, date(started_at, 'localtime'),
                    SUM(status = 'success'), SUM(status = 'error'), SUM(status NOT IN ('success', 'error'))
             FROM flow_runs WHERE status NOT IN ('running', 'waiting')
             GROUP BY flow_id, date(started_at, 'localtime');",
        )?;
    }
    Ok(())
}

/// Notes kept as Markdown files in a repository — "Save in a repository" and "Send to Notes". The
/// note's file (project and path), and the repository a book collects those files for. See the
/// columns in the `CREATE TABLE`s above, which a fresh database already has; this is the same
/// belt-and-braces `add_repo_origin_to_diagrams` uses.
pub(crate) fn add_repo_origin_to_notes(conn: &Connection) -> rusqlite::Result<()> {
    for (table, column) in [
        ("notes", "origin_project_id"),
        ("notes", "origin_path"),
        ("note_books", "origin_project_id"),
    ] {
        if table_exists(conn, table)? && !has_column(conn, table, column)? {
            conn.execute_batch(&format!(
                "ALTER TABLE {table} ADD COLUMN {column} TEXT NOT NULL DEFAULT '';"
            ))?;
        }
    }
    // After the columns, for the reason given on `idx_diagrams_origin`.
    if table_exists(conn, "notes")? {
        conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_notes_origin \
             ON notes (origin_project_id, origin_path) WHERE origin_path <> '';",
        )?;
    }
    Ok(())
}

/// Several agents on one goal, each in its own worktree — a "race", whose results are compared and
/// one of them kept. The tasks of a race are otherwise ordinary tasks; this id is the only thing
/// that says they belong together, and it is deliberately not a foreign key: the race is a fact
/// about how they were started, and deleting one of them must leave the rest readable.
///
/// Belt-and-braces with the `CREATE TABLE` above, the same as [`add_repo_origin_to_notes`].
pub(crate) fn add_batch_to_agent_tasks(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "agent_tasks")? && !has_column(conn, "agent_tasks", "batch_id")? {
        conn.execute_batch("ALTER TABLE agent_tasks ADD COLUMN batch_id TEXT NOT NULL DEFAULT '';")?;
    }
    Ok(())
}

/// The index one list of the flows explorer is read and appended to by — a folder's flows, or the
/// root's, in their dragged order. Made by [`seed_manual_flow_order`] and nowhere else, because its
/// presence is also what says that this database's flows have been numbered for that order.
const FLOW_ORDER_INDEX: &str = "idx_flows_manual_order";

/// Flows and their folders were listed by name, whatever `sort_order` held — creation order, which
/// nobody saw. Now that they can be dragged into an order of their own, that column is what the
/// explorer draws, so it is renumbered once, by name: the first launch with dragging shows every list
/// exactly as the last one without it did.
///
/// Once — run again, it would undo every order dragged since. The marker is [`FLOW_ORDER_INDEX`],
/// made in the same transaction as the renumbering: a database that has it was numbered, and a
/// fresh one gets it with nothing to number. Not a row in `app_settings`, which a new database
/// starts without and nothing should have to know to ignore.
pub(crate) fn seed_manual_flow_order(conn: &Connection) -> rusqlite::Result<()> {
    for table in ["flows", "flow_folders"] {
        if !table_exists(conn, table)? {
            return Ok(());
        }
    }
    let done: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?1)",
        params![FLOW_ORDER_INDEX],
        |row| row.get(0),
    )?;
    if done {
        return Ok(());
    }
    // A SAVEPOINT, not a transaction: this runs inside `db::migrate`'s own, and `BEGIN` there is an
    // error. Outside one (a test calling it directly) a savepoint acts as a transaction of its own.
    conn.execute_batch("SAVEPOINT seed_manual_flow_order;")?;
    let seeded = (|| {
        renumber_by_name(
            conn,
            "SELECT id, name, workspace_id FROM flow_folders",
            "UPDATE flow_folders SET sort_order = ?2 WHERE id = ?1",
        )?;
        renumber_by_name(
            conn,
            "SELECT id, name, workspace_id || '/' || COALESCE(folder_id, '') FROM flows",
            "UPDATE flows SET sort_order = ?2 WHERE id = ?1",
        )?;
        conn.execute_batch(&format!(
            "CREATE INDEX IF NOT EXISTS {FLOW_ORDER_INDEX} ON flows (workspace_id, folder_id, sort_order);"
        ))
    })();
    match seeded {
        Ok(()) => conn.execute_batch("RELEASE seed_manual_flow_order;"),
        Err(e) => {
            let _ = conn.execute_batch(
                "ROLLBACK TO seed_manual_flow_order; RELEASE seed_manual_flow_order;",
            );
            Err(e)
        }
    }
}

/// Renumbers the rows `select` lists — `(id, name, group)` — by name within each group, from zero.
fn renumber_by_name(conn: &Connection, select: &str, update: &str) -> rusqlite::Result<()> {
    let mut statement = conn.prepare(select)?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut groups: std::collections::BTreeMap<String, Vec<(String, String)>> =
        std::collections::BTreeMap::new();
    for (id, name, group) in rows {
        groups.entry(group).or_default().push((id, name));
    }
    let mut update = conn.prepare(update)?;
    for (_, mut members) in groups {
        members.sort_by(|a, b| natural_cmp(&a.1, &b.1).then_with(|| a.0.cmp(&b.0)));
        for (index, (id, _)) in members.iter().enumerate() {
            update.execute(params![id, index as i64])?;
        }
    }
    Ok(())
}

/// The order a name sorts in for a person: case and accents folded, a run of digits compared as the
/// number it is — "Flow 2" before "Flow 10". What the explorer's `localeCompare` with `numeric: true`
/// and base sensitivity did, close enough that a list renumbered by it reads as it did.
fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    fn fold(text: &str) -> Vec<char> {
        text.chars()
            .flat_map(char::to_lowercase)
            .map(|c| match c {
                'á' | 'à' | 'ä' | 'â' | 'ã' => 'a',
                'é' | 'è' | 'ë' | 'ê' => 'e',
                'í' | 'ì' | 'ï' | 'î' => 'i',
                'ó' | 'ò' | 'ö' | 'ô' | 'õ' => 'o',
                'ú' | 'ù' | 'ü' | 'û' => 'u',
                'ñ' => 'n',
                'ç' => 'c',
                other => other,
            })
            .collect()
    }
    let (a, b) = (fold(a), fold(b));
    let (mut i, mut j) = (0, 0);
    while i < a.len() && j < b.len() {
        if a[i].is_ascii_digit() && b[j].is_ascii_digit() {
            let start = (i, j);
            while i < a.len() && a[i].is_ascii_digit() {
                i += 1;
            }
            while j < b.len() && b[j].is_ascii_digit() {
                j += 1;
            }
            let x: String = a[start.0..i].iter().collect();
            let y: String = b[start.1..j].iter().collect();
            let (x, y) = (x.trim_start_matches('0'), y.trim_start_matches('0'));
            let order = x.len().cmp(&y.len()).then_with(|| x.cmp(y));
            if order != Ordering::Equal {
                return order;
            }
        } else {
            if a[i] != b[j] {
                return a[i].cmp(&b[j]);
            }
            i += 1;
            j += 1;
        }
    }
    (a.len() - i).cmp(&(b.len() - j))
}

/// Flows kept as files in a repository — see `flows::repo`. One row per linked flow: the project,
/// the file's path inside it, and the hash of the bytes last written or read, which is how a pull or
/// a checkout that changed the file is told from the file this app left there.
pub(crate) fn add_flow_repo_links(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS flow_repo_links (
            flow_id      TEXT PRIMARY KEY,
            project_id   TEXT NOT NULL,
            path         TEXT NOT NULL,
            file_hash    TEXT NOT NULL DEFAULT '',
            synced_at    TEXT NOT NULL DEFAULT ''
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_flow_repo_links_file ON flow_repo_links (project_id, path);
        "#,
    )
}

/// Flows shared through the user's own Supabase project — see `flows::share`. One row per shared
/// flow, keyed by the flow's id (which is also the share's). The share token and the host's secret
/// are in the credential store, never here.
///
/// `base` is the `updated_at` both sides last agreed on: the flow moved here when its own
/// `updated_at` differs, moved there when the remote item's does — both is a conflict, and the
/// remote version waits in `conflict` (neither applied nor overwritten) until the user picks.
pub(crate) fn add_flow_shares(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS flow_shares (
            flow_id      TEXT PRIMARY KEY,
            project_url  TEXT NOT NULL,
            name         TEXT NOT NULL DEFAULT '',
            -- owner | member
            role         TEXT NOT NULL,
            -- The server's synced_at of the newest change pulled.
            cursor       TEXT NOT NULL DEFAULT '',
            base         TEXT NOT NULL DEFAULT '',
            -- JSON: the remote version frozen while both sides changed.
            conflict     TEXT,
            conflict_at  TEXT,
            last_error   TEXT NOT NULL DEFAULT '',
            synced_at    TEXT NOT NULL DEFAULT ''
        );
        "#,
    )
}

/// What a flow runs, hashed, and the hash the user trusted — see `flow_queries::FlowMeta::trusted`.
///
/// The flows already here were written in this app before trust existed, so they start trusted, the
/// way `api_trust::migrate` seeded the API scripts: what someone typed into their own editor is
/// theirs. The hash is computed here rather than in SQL because it is over the parsed document.
pub(crate) fn add_trust_to_flows(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "flows")? || has_column(conn, "flows", "exec_hash")? {
        return Ok(());
    }
    conn.execute_batch(
        "ALTER TABLE flows ADD COLUMN exec_hash TEXT NOT NULL DEFAULT '';
         ALTER TABLE flows ADD COLUMN trusted_hash TEXT NOT NULL DEFAULT '';",
    )?;
    let rows: Vec<(String, String)> = {
        let mut statement = conn.prepare("SELECT id, spec FROM flows")?;
        let collected = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        collected
    };
    for (id, text) in rows {
        let Ok(parsed) = crate::flows::spec::parse(&text) else { continue };
        let hash = crate::flows::spec::executable_hash(&parsed);
        conn.execute("UPDATE flows SET exec_hash = ?2, trusted_hash = ?2 WHERE id = ?1", rusqlite::params![id, hash])?;
    }
    Ok(())
}

/// Runs parked at a node until someone decides — an approval, a call to the run's resume URL, a
/// time that comes (`flows::waits`). One row per wait; `decided_at` is null while it is open, and
/// the guarded `UPDATE … WHERE decided_at IS NULL` is what makes deciding twice impossible — the
/// desk and the phone may both press Approve.
///
/// No foreign key to `flow_runs`, like `flow_run_nodes` has none to `flows`: a run's rows go when
/// its run is deleted (`flow_run_queries::delete_run`), and a wait outliving its run is harmless.
pub(crate) fn add_flow_waits(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS flow_waits (
            id           TEXT PRIMARY KEY,
            run_id       TEXT NOT NULL,
            flow_id      TEXT NOT NULL,
            workspace_id TEXT NOT NULL,
            flow_name    TEXT NOT NULL DEFAULT '',
            node_id      TEXT NOT NULL,
            node_name    TEXT NOT NULL DEFAULT '',
            -- approval | webhook | time
            kind         TEXT NOT NULL,
            message      TEXT NOT NULL DEFAULT '',
            created_at   TEXT NOT NULL,
            expires_at   TEXT,
            decided_at   TEXT,
            -- approved | rejected | resumed | expired | canceled
            decision     TEXT NOT NULL DEFAULT '',
            decided_by   TEXT NOT NULL DEFAULT '',
            -- JSON: a call's body, an approver's comment
            payload      TEXT NOT NULL DEFAULT 'null'
        );
        CREATE INDEX IF NOT EXISTS idx_flow_waits_open ON flow_waits (decided_at, workspace_id);
        CREATE INDEX IF NOT EXISTS idx_flow_waits_run ON flow_waits (run_id);
        "#,
    )
}

/// The Flujos workspace — see `crate::flows` and `flow_queries`.
///
/// A flow is one `spec` document per row, like an API request, so no node type or parameter will
/// ever need a column here. What the table does hold is what the explorer draws without opening a
/// flow (`node_count`, `trigger_types`, both derived on save) and the two facts a later milestone's
/// scheduler reads: `active`, and the `version` saves are checked against.
///
/// `scope` from the start, as `add_scope_to_scoped_tables` gave the other shelves: `'global'` puts
/// a flow on every workspace's shelf and `rehome_global_rows` keeps it when its home is deleted.
/// Folders are workspace-only and flat for now; `parent_id` is there so nesting them later is not a
/// migration. History lives in `doc_versions` under the kind `flow`, beside notes and diagrams.
pub(crate) fn add_flow_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS flow_folders (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            parent_id    TEXT REFERENCES flow_folders(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_flow_folders_tree
            ON flow_folders (workspace_id, parent_id, sort_order);
        CREATE TABLE IF NOT EXISTS flows (
            id            TEXT PRIMARY KEY,
            workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            scope         TEXT NOT NULL DEFAULT 'workspace',
            folder_id     TEXT REFERENCES flow_folders(id) ON DELETE SET NULL,
            name          TEXT NOT NULL,
            description   TEXT NOT NULL DEFAULT '',
            spec          TEXT NOT NULL,
            node_count    INTEGER NOT NULL DEFAULT 0,
            trigger_types TEXT NOT NULL DEFAULT '[]',
            active        INTEGER NOT NULL DEFAULT 0,
            version       INTEGER NOT NULL DEFAULT 1,
            sort_order    INTEGER NOT NULL DEFAULT 0,
            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_flows_workspace ON flows (workspace_id, sort_order);
        CREATE INDEX IF NOT EXISTS idx_flows_folder ON flows (folder_id, sort_order);
        "#,
    )
}

/// What running a flow leaves behind, and the three things a flow keeps beside its spec.
///
/// - `flow_runs` / `flow_run_nodes`: one row per execution and per node in it — the list the
///   Executions view reads and the waterfall it draws. The items themselves are files under
///   `paths::flow_runs_dir()`, one per node; a row is the index, not the data. **No foreign key from
///   `flow_runs` to `flows`**, deliberately: these rows are never backed up, so a restore that
///   replaces `flows` would leave them pointing at nothing and `foreign_key_check` would count each
///   one. Orphans are swept at launch instead (`flows::runs::sweep`), which also removes their files.
/// - `flow_pins`: output a node is pinned to while the flow is edited — authored test data, so it
///   travels with the flow in a backup, but kept out of the spec so 50 versions do not each carry it.
/// - `flow_state`: what a flow remembers between runs (`data.state`, dedupe across runs).
/// - `flow_variables` and `flow_credentials`: the workspace's `$vars` and the named credentials a
///   node points at. A credential row holds only what is safe to show (kind, user name, header
///   name); its secret is in the OS keychain under `flow-cred:<id>`.
pub(crate) fn add_flow_run_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS flow_runs (
            id           TEXT PRIMARY KEY,
            flow_id      TEXT NOT NULL,
            workspace_id TEXT NOT NULL,
            flow_name    TEXT NOT NULL DEFAULT '',
            flow_version INTEGER NOT NULL DEFAULT 0,
            mode         TEXT NOT NULL,
            trigger_node TEXT NOT NULL DEFAULT '',
            target_node  TEXT NOT NULL DEFAULT '',
            status       TEXT NOT NULL,
            error        TEXT NOT NULL DEFAULT '',
            error_node   TEXT NOT NULL DEFAULT '',
            started_at   TEXT NOT NULL,
            finished_at  TEXT,
            duration_ms  INTEGER,
            data_bytes   INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_flow_runs_flow ON flow_runs (flow_id, started_at);
        CREATE INDEX IF NOT EXISTS idx_flow_runs_status ON flow_runs (status);
        CREATE TABLE IF NOT EXISTS flow_run_nodes (
            run_id       TEXT NOT NULL REFERENCES flow_runs(id) ON DELETE CASCADE,
            node_id      TEXT NOT NULL,
            node_name    TEXT NOT NULL,
            node_type    TEXT NOT NULL,
            status       TEXT NOT NULL,
            started_at   TEXT,
            finished_at  TEXT,
            duration_ms  INTEGER,
            items_in     INTEGER NOT NULL DEFAULT 0,
            items_out    TEXT NOT NULL DEFAULT '[]',
            attempts     INTEGER NOT NULL DEFAULT 0,
            error        TEXT NOT NULL DEFAULT '',
            seq          INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (run_id, node_id)
        );
        CREATE TABLE IF NOT EXISTS flow_pins (
            flow_id    TEXT NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
            node_id    TEXT NOT NULL,
            items      TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (flow_id, node_id)
        );
        CREATE TABLE IF NOT EXISTS flow_state (
            flow_id    TEXT NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
            key        TEXT NOT NULL,
            value      TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (flow_id, key)
        );
        CREATE TABLE IF NOT EXISTS flow_variables (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            scope        TEXT NOT NULL DEFAULT 'workspace',
            name         TEXT NOT NULL,
            value        TEXT NOT NULL DEFAULT '',
            updated_at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_flow_variables_workspace ON flow_variables (workspace_id, name);
        CREATE TABLE IF NOT EXISTS flow_credentials (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            scope        TEXT NOT NULL DEFAULT 'workspace',
            name         TEXT NOT NULL,
            kind         TEXT NOT NULL,
            meta         TEXT NOT NULL DEFAULT '{}',
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_flow_credentials_workspace ON flow_credentials (workspace_id, name);
        "#,
    )
}

/// The hybrid task's two tables — see `crate::hybrid`.
///
/// `hybrid_runs` is the configuration a run was created with, frozen: changing the local model in
/// Settings must not move a run that is already planned against the old one's budget. The API key
/// is never here — only whether one is used, and the keychain holds it.
///
/// `hybrid_items` is the plan, one row per task the planner wrote, walked by the execute step. Not
/// chain steps, on purpose: a chain is a list fixed at creation, and the plan does not exist until
/// the first step has run.
///
/// Both cascade from `agent_chains`, which is what `delete_chain` relies on.
pub(crate) fn add_hybrid_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS hybrid_runs (
            chain_id        TEXT PRIMARY KEY REFERENCES agent_chains(id) ON DELETE CASCADE,
            backend         TEXT NOT NULL,
            base_url        TEXT NOT NULL DEFAULT '',
            model           TEXT NOT NULL,
            ctx             INTEGER NOT NULL,
            budget_input    INTEGER NOT NULL,
            budget_output   INTEGER NOT NULL,
            delegate        TEXT NOT NULL,
            on_fail         TEXT NOT NULL,
            review_mode     TEXT NOT NULL,
            unload          INTEGER NOT NULL DEFAULT 1,
            thinking        INTEGER NOT NULL DEFAULT 0,
            plan_summary    TEXT NOT NULL DEFAULT '',
            plan_risks      TEXT NOT NULL DEFAULT '[]',
            checks_json     TEXT NOT NULL DEFAULT '[]',
            approved_checks TEXT NOT NULL DEFAULT '[]',
            gate_note       TEXT NOT NULL DEFAULT '',
            baseline_commit TEXT NOT NULL DEFAULT '',
            plan_input_tokens    INTEGER NOT NULL DEFAULT 0,
            plan_output_tokens   INTEGER NOT NULL DEFAULT 0,
            review_input_tokens  INTEGER NOT NULL DEFAULT 0,
            review_output_tokens INTEGER NOT NULL DEFAULT 0,
            direct          INTEGER NOT NULL DEFAULT 0,
            fix_round       INTEGER NOT NULL DEFAULT 0,
            review_skip     TEXT NOT NULL DEFAULT '',
            created_at      TEXT NOT NULL,
            updated_at      TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS hybrid_items (
            id              TEXT PRIMARY KEY,
            chain_id        TEXT NOT NULL REFERENCES agent_chains(id) ON DELETE CASCADE,
            ord             INTEGER NOT NULL,
            task_key        TEXT NOT NULL,
            title           TEXT NOT NULL,
            file            TEXT NOT NULL,
            action          TEXT NOT NULL,
            regions_json    TEXT NOT NULL DEFAULT '[]',
            instruction     TEXT NOT NULL,
            context_json    TEXT NOT NULL DEFAULT '[]',
            acceptance_json TEXT NOT NULL DEFAULT '[]',
            depends_on_json TEXT NOT NULL DEFAULT '[]',
            difficulty      TEXT NOT NULL,
            assignee        TEXT NOT NULL,
            enabled         INTEGER NOT NULL DEFAULT 1,
            status          TEXT NOT NULL DEFAULT 'pending',
            attempts        INTEGER NOT NULL DEFAULT 0,
            error           TEXT NOT NULL DEFAULT '',
            error_code      TEXT NOT NULL DEFAULT '',
            tokens_in       INTEGER NOT NULL DEFAULT 0,
            tokens_out      INTEGER NOT NULL DEFAULT 0,
            ms              INTEGER NOT NULL DEFAULT 0,
            lines_added     INTEGER NOT NULL DEFAULT 0,
            lines_removed   INTEGER NOT NULL DEFAULT 0,
            hash_before     TEXT NOT NULL DEFAULT '',
            hash_after      TEXT NOT NULL DEFAULT '',
            project_id      TEXT NOT NULL DEFAULT '',
            round           INTEGER NOT NULL DEFAULT 0,
            updated_at      TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_hybrid_items_chain ON hybrid_items(chain_id, ord);
        "#,
    )?;
    // Tables created before a column existed get it here.
    for (table, column, ddl) in [
        ("hybrid_items", "error_code", "ALTER TABLE hybrid_items ADD COLUMN error_code TEXT NOT NULL DEFAULT '';"),
        ("hybrid_items", "project_id", "ALTER TABLE hybrid_items ADD COLUMN project_id TEXT NOT NULL DEFAULT '';"),
        ("hybrid_items", "round", "ALTER TABLE hybrid_items ADD COLUMN round INTEGER NOT NULL DEFAULT 0;"),
        ("hybrid_runs", "direct", "ALTER TABLE hybrid_runs ADD COLUMN direct INTEGER NOT NULL DEFAULT 0;"),
        ("hybrid_runs", "fix_round", "ALTER TABLE hybrid_runs ADD COLUMN fix_round INTEGER NOT NULL DEFAULT 0;"),
        ("hybrid_runs", "review_skip", "ALTER TABLE hybrid_runs ADD COLUMN review_skip TEXT NOT NULL DEFAULT '';"),
    ] {
        if !has_column(conn, table, column)? {
            conn.execute_batch(ddl)?;
        }
    }
    Ok(())
}

/// Lets a saved template be a hybrid task rather than a list of steps: `kind` says which, and a
/// hybrid one keeps its settings in `config` (JSON — see `hybrid_queries::HybridTemplateConfig`)
/// and has no step rows. Every template that existed before is a chain.
fn add_kind_to_chain_templates(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "workspace_chain_templates")? {
        return Ok(());
    }
    if !has_column(conn, "workspace_chain_templates", "kind")? {
        conn.execute_batch("ALTER TABLE workspace_chain_templates ADD COLUMN kind TEXT NOT NULL DEFAULT 'chain';")?;
    }
    if !has_column(conn, "workspace_chain_templates", "config")? {
        conn.execute_batch("ALTER TABLE workspace_chain_templates ADD COLUMN config TEXT NOT NULL DEFAULT '';")?;
    }
    Ok(())
}

/// Gives an already-created `chat_conversations` the column a thread continued from another carries
/// — see the table comment. Empty is what every thread that existed before this was: started on its
/// own.
fn add_continued_from_to_chat_conversations(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "chat_conversations")? && !has_column(conn, "chat_conversations", "continued_from")? {
        conn.execute_batch("ALTER TABLE chat_conversations ADD COLUMN continued_from TEXT NOT NULL DEFAULT '';")?;
    }
    Ok(())
}

/// The assistant panel's **workspace chat**: a `chat_conversations` row that talks to every
/// repository of one workspace at once (see `crate::workspace_chat`).
///
/// - `workspace_scope` = 1 marks it. The chat workspace's flat list and its search skip these rows —
///   they live in the panel of the workspace they belong to, and nowhere else.
/// - `agent_id` is the SDD/Harness agent (`workspace_agents.id`) answering it, `''` for none: its
///   provider, model, account and prompt are read live at each turn.
/// - `focus_chain_id` is the chain (story run, hybrid run, plain chain) it was opened to carry on,
///   `''` for none: its full brief is handed over once per engine session.
///
/// Defaults are what every row that existed before this was: an ordinary chat-workspace thread.
/// «Pausar» in a repository's assistant (`crate::chat_pause`): one mark per paused conversation, by
/// the `activity_log.session_id` its turns file under. The chat workspace keeps its own on the
/// conversation's row (`chat_conversations.paused`); a repository conversation has no row of its own.
fn add_panel_pauses(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS panel_pauses (
            conversation_id TEXT PRIMARY KEY,
            project_id      TEXT NOT NULL,
            pause           TEXT NOT NULL
        );",
    )
}

fn add_workspace_scope_to_chat_conversations(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "chat_conversations")? {
        return Ok(());
    }
    for (column, ddl) in [
        ("workspace_scope", "ALTER TABLE chat_conversations ADD COLUMN workspace_scope INTEGER NOT NULL DEFAULT 0;"),
        ("agent_id", "ALTER TABLE chat_conversations ADD COLUMN agent_id TEXT NOT NULL DEFAULT '';"),
        ("focus_chain_id", "ALTER TABLE chat_conversations ADD COLUMN focus_chain_id TEXT NOT NULL DEFAULT '';"),
        // «Pausar» (`crate::chat_pause::Pause`, as JSON): `''` for a conversation that is not paused.
        ("paused", "ALTER TABLE chat_conversations ADD COLUMN paused TEXT NOT NULL DEFAULT '';"),
    ] {
        if !has_column(conn, "chat_conversations", column)? {
            conn.execute_batch(ddl)?;
        }
    }
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_chat_conversations_workspace_scope
            ON chat_conversations(workspace_id, workspace_scope, updated_at DESC);",
    )?;
    Ok(())
}

/// The assistant panel's `/clear`, kept on disk — and the column a thread moved to the chat workspace
/// carries them in.
///
/// `conversation_resets` is one row per `/clear` in a repository conversation, keyed like
/// `conversation_titles` by the app's conversation id. It used to be a flag in one window's memory,
/// so a restart, another window, a phone or a move to the chat workspace all resumed the session the
/// user had asked to leave behind. The row is the promise; `queries::conversation_reset_pending`
/// keeps it for whoever sends next.
fn add_context_resets(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS conversation_resets (
            id          TEXT PRIMARY KEY,
            session_id  TEXT NOT NULL,
            project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            created_at  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_conversation_resets_session ON conversation_resets(session_id);
        -- A repository conversation's compaction (`queries::PanelCompaction`): the summary that
        -- stands in for its turns up to `through` whenever the conversation is told again.
        CREATE TABLE IF NOT EXISTS conversation_compactions (
            session_id  TEXT PRIMARY KEY,
            project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            summary     TEXT NOT NULL,
            through     TEXT NOT NULL,
            turns       INTEGER NOT NULL DEFAULT 0,
            created_at  TEXT NOT NULL
        );",
    )?;
    if table_exists(conn, "chat_conversations")? && !has_column(conn, "chat_conversations", "context_resets")? {
        conn.execute_batch("ALTER TABLE chat_conversations ADD COLUMN context_resets TEXT NOT NULL DEFAULT '';")?;
    }
    Ok(())
}

/// Gives an already-created `chat_conversations` the two columns a thread moved in from the
/// assistant panel carries — see the table comment. Nullable, and NULL is exactly what every thread
/// that existed before this was: started here.
fn add_move_to_chat_conversations(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "chat_conversations")? {
        return Ok(());
    }
    if !has_column(conn, "chat_conversations", "moved_at")? {
        conn.execute_batch("ALTER TABLE chat_conversations ADD COLUMN moved_at TEXT;")?;
    }
    if !has_column(conn, "chat_conversations", "moved_through_turn")? {
        conn.execute_batch("ALTER TABLE chat_conversations ADD COLUMN moved_through_turn INTEGER;")?;
    }
    Ok(())
}

/// The MCP servers declared in CodeFlow for every model — see `crate::mcp_registry`.
///
/// `mcp_servers` follows the row-scope pattern (`scope` global | workspace, `workspace_id` its home,
/// re-homed when that workspace is deleted — see `queries::rehome_global_rows`). Its `env` and
/// `headers` hold keychain markers, never values. `mcp_trust` is the set of launch specs the user
/// approved: it never travels in a backup, and a restore empties it, so a server that arrives any
/// other way than being written here has to be approved before it runs.
fn add_mcp_registry(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS mcp_servers (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            scope        TEXT NOT NULL DEFAULT 'global',
            name         TEXT NOT NULL,
            transport    TEXT NOT NULL DEFAULT 'stdio',
            command      TEXT NOT NULL DEFAULT '',
            args         TEXT NOT NULL DEFAULT '[]',
            env          TEXT NOT NULL DEFAULT '{}',
            url          TEXT NOT NULL DEFAULT '',
            headers      TEXT NOT NULL DEFAULT '{}',
            enabled      INTEGER NOT NULL DEFAULT 1,
            default_on   INTEGER NOT NULL DEFAULT 0,
            excluded     TEXT NOT NULL DEFAULT '[]',
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_mcp_servers_workspace ON mcp_servers(workspace_id);
        CREATE TABLE IF NOT EXISTS mcp_trust (
            hash       TEXT PRIMARY KEY,
            trusted_at TEXT NOT NULL
        );",
    )
}

/// Several accounts per AI CLI — see `crate::ai_accounts` for what an account is.
///
/// Two tables and one column in six more, and the column means two different things depending on
/// the table, on purpose:
///
/// - **Stamps** — `chat_conversations`, `activity_log`, `ai_usage`: the account a turn actually ran
///   as. `NULL` is the system account, which is also what every row written before this existed
///   ran as, so no backfill is needed. A resume token is only reused under the account it was
///   stamped with.
/// - **Preferences** — `workspace_agents`, and the copies `agent_tasks` / `agent_chain_steps` take
///   when they are created, the same way they copy the agent's provider and model: `NULL` means
///   "automatic" (resolved per run from the workspace), `'system'` the system account, anything
///   else an account id.
///
/// `workspace_ai_accounts` holds a workspace's default per provider — an id or `'system'`; no row
/// means "inherit the provider's default".
fn add_ai_accounts(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS ai_accounts (
            id          TEXT PRIMARY KEY,
            provider    TEXT NOT NULL,
            label       TEXT NOT NULL,
            created_at  TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS workspace_ai_accounts (
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            provider     TEXT NOT NULL,
            account      TEXT NOT NULL,
            PRIMARY KEY (workspace_id, provider)
         );",
    )?;
    for table in [
        "chat_conversations",
        "activity_log",
        "ai_usage",
        "workspace_agents",
        "agent_tasks",
        "agent_chain_steps",
    ] {
        if table_exists(conn, table)? && !has_column(conn, table, "account_id")? {
            conn.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN account_id TEXT;"))?;
        }
    }
    Ok(())
}

/// Carries an install that was talking to an OpenAI-compatible endpoint over to Cline.
///
/// The same move the Ollama one above made, one engine later and for the same reason: the HTTP
/// engine could only *complete text*, so every flow that needed tools was hidden whenever it was
/// selected. Cline reaches the identical endpoints — `cline auth openai`, or any OpenAI-compatible
/// base URL configured inside it — and reaches them with tools, which left nothing for a second
/// implementation to be better at.
///
/// Three things move, and again nothing is invented:
///  - every `ai_provider*` setting reading `openai` now reads `cline`,
///  - `openai_model` and its per-task siblings become `cline_*` as `openai/<model>`, which is the
///    same model addressed the way Cline addresses one,
///  - `openai_binary_path` is dropped: it held a base URL, and a URL is not a path to a binary —
///    left behind, the new engine would try to *launch* `https://api.openai.com/v1`. Its absence
///    means "use the default", which is the `cline` on `PATH`.
///
/// **The API key is deliberately left where it is.** It lives in the OS credential store, not in
/// this database, and deleting a credential is not a migration's business — the user may want to
/// paste it into Cline. Nothing reads it any more; it is inert until removed by hand.
///
/// One thing this cannot do for the user: Cline has to be authenticated against that provider once
/// (`cline auth openai`) or the first run reports it. Same caveat the Ollama move carried.
///
/// An existing `cline_*` value always wins — this only fills gaps. Idempotent.
fn move_openai_settings_to_cline(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "app_settings")? {
        return Ok(());
    }
    conn.execute(
        "UPDATE app_settings SET value = 'cline'
         WHERE (key = 'ai_provider' OR key LIKE 'ai_provider\\_%' ESCAPE '\\')
           AND value = 'openai'",
        [],
    )?;
    let mut stmt = conn.prepare(
        "SELECT key, value FROM app_settings
         WHERE key = 'openai_model' OR (key LIKE 'openai\\_%\\_model' ESCAPE '\\')",
    )?;
    let rows: Vec<(String, String)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    drop(stmt);
    for (key, value) in rows {
        let model = value.trim();
        if !model.is_empty() {
            let qualified =
                if model.contains('/') { model.to_string() } else { format!("openai/{model}") };
            conn.execute(
                "INSERT INTO app_settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO NOTHING",
                params![key.replacen("openai_", "cline_", 1), qualified],
            )?;
        }
        conn.execute("DELETE FROM app_settings WHERE key = ?1", params![key])?;
    }
    conn.execute("DELETE FROM app_settings WHERE key = 'openai_binary_path'", [])?;

    // The roster agents and the chain steps pin their own provider + model — same two tables, and
    // same reason for stopping there: `agent_tasks` and `story_batches` record what *did* run, and
    // rewriting history would have it claim a run happened on an engine that did not exist.
    for table in ["workspace_agents", "agent_chain_steps"] {
        if !table_exists(conn, table)? || !has_column(conn, table, "provider")? {
            continue;
        }
        conn.execute(
            &format!(
                "UPDATE {table}
                    SET model = CASE
                            WHEN TRIM(model) = '' OR INSTR(model, '/') > 0 THEN model
                            ELSE 'openai/' || model
                        END,
                        provider = 'cline'
                  WHERE provider = 'openai'"
            ),
            [],
        )?;
    }
    Ok(())
}

/// Carries an install that was running local models on the old Ollama engine over to Cline.
///
/// The Ollama engine was an HTTP client for `POST /api/chat` — a completion endpoint, so it could
/// never edit a file. Cline drives the *same* local models through `-P ollama` and can, which is
/// why it replaced it outright rather than joining it. What it does not share is the shape of the
/// settings: the old engine's "binary" was a base URL, and its model was a bare `qwen2.5-coder`,
/// while Cline is a real executable addressed with `provider/model`. Left alone, an install that
/// had Ollama selected would come back up trying to *launch* `http://localhost:11434`.
///
/// So three things move, and nothing is invented:
///  - every `ai_provider*` setting reading `ollama`/`local` now reads `cline`,
///  - `ollama_model` (and the per-task overrides) becomes `cline_model` as `ollama/<model>`, which
///    is the same model on the same machine, now named the way Cline names it,
///  - `ollama_binary_path` is dropped rather than copied: a URL is not a path to anything, and
///    leaving it would point the new engine at a binary that does not exist. Its absence means
///    "use the default", which is the `cline` on `PATH`.
///
/// An existing `cline_*` value always wins — this only fills gaps. Idempotent: the second run finds
/// no `ollama` rows left to move.
fn move_ollama_settings_to_cline(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "app_settings")? {
        return Ok(());
    }
    conn.execute(
        "UPDATE app_settings SET value = 'cline'
         WHERE (key = 'ai_provider' OR key LIKE 'ai_provider\\_%' ESCAPE '\\')
           AND value IN ('ollama', 'local')",
        [],
    )?;
    // `ollama_model` → `cline_model`, `ollama_review_model` → `cline_review_model`, … The model id
    // gains the `ollama/` prefix Cline needs to route it; an id that somehow already carries a
    // provider is left as it is.
    let mut stmt = conn.prepare(
        "SELECT key, value FROM app_settings
         WHERE key = 'ollama_model' OR (key LIKE 'ollama\\_%\\_model' ESCAPE '\\')",
    )?;
    let rows: Vec<(String, String)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    drop(stmt);
    for (key, value) in rows {
        let model = value.trim();
        if !model.is_empty() {
            let qualified =
                if model.contains('/') { model.to_string() } else { format!("ollama/{model}") };
            conn.execute(
                "INSERT INTO app_settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO NOTHING",
                params![key.replacen("ollama_", "cline_", 1), qualified],
            )?;
        }
        conn.execute("DELETE FROM app_settings WHERE key = ?1", params![key])?;
    }
    conn.execute("DELETE FROM app_settings WHERE key = 'ollama_binary_path'", [])?;

    // The roster agents and the chain steps pin a provider + model of their own, so they need the
    // same rewrite or they would run the old id. Only these two: `agent_tasks` and `story_batches`
    // also carry a provider, but theirs is a record of what *did* run. Rewriting those would not
    // fix anything — they are never executed again — and would leave the history claiming a run
    // happened on an engine that did not exist that day.
    for table in ["workspace_agents", "agent_chain_steps"] {
        if !table_exists(conn, table)? || !has_column(conn, table, "provider")? {
            continue;
        }
        conn.execute(
            &format!(
                "UPDATE {table}
                    SET model = CASE
                            WHEN TRIM(model) = '' OR INSTR(model, '/') > 0 THEN model
                            ELSE 'ollama/' || model
                        END,
                        provider = 'cline'
                  WHERE provider IN ('ollama', 'local')"
            ),
            [],
        )?;
    }
    Ok(())
}

/// The Notes trash: `notes.deleted_at`, empty on a live note. See `note_queries::trash_note`.
///
/// In the `CREATE TABLE` too, like the other late columns, so the two cannot disagree about the
/// default. Nothing to backfill: every note that exists today is live.
fn add_trash_to_notes(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "notes")? && !has_column(conn, "notes", "deleted_at")? {
        conn.execute_batch("ALTER TABLE notes ADD COLUMN deleted_at TEXT NOT NULL DEFAULT '';")?;
    }
    Ok(())
}

/// Gives every note a book, which is now an invariant rather than a preference.
///
/// The Notes workspace used to treat "no book" as an ordinary place — the root of the tree, where a
/// note just written sat until it was filed. It no longer is: the main view browses *books*, and a
/// note outside every book would be a note with nowhere to be shown from. Rows written under the
/// old rule have to be brought inside before that view can be trusted, and this is the one moment
/// that can be done for them.
///
/// The destination is the workspace's first book if it has one — a person with a single book meant
/// that book — and otherwise a new one. Notes keep their relative order: they are appended in
/// `sort_order` order after whatever the destination already held, so a list arranged by hand is
/// not shuffled by being moved indoors.
///
/// A no-op the second time it runs, and on every database that never had a loose note.
fn file_loose_notes_into_a_book(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "notes")? || !table_exists(conn, "note_books")? {
        return Ok(());
    }
    let workspaces: Vec<String> = conn
        .prepare("SELECT DISTINCT workspace_id FROM notes WHERE book_id IS NULL AND deleted_at = ''")?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    for workspace_id in workspaces {
        let existing: Option<String> = conn
            .query_row(
                "SELECT id FROM note_books WHERE workspace_id = ?1 AND parent_id IS NULL \
                 ORDER BY sort_order, name LIMIT 1",
                params![&workspace_id],
                |row| row.get(0),
            )
            .optional()?;

        let book_id = match existing {
            Some(id) => id,
            None => {
                let id = uuid::Uuid::new_v4().to_string();
                let timestamp = super::queries::now();
                conn.execute(
                    "INSERT INTO note_books \
                     (id, workspace_id, parent_id, name, color, sort_order, created_at, updated_at) \
                     VALUES (?1, ?2, NULL, 'General', '', 0, ?3, ?3)",
                    params![&id, &workspace_id, &timestamp],
                )?;
                id
            }
        };

        // Appended after the destination's own notes, in the order they were in at the root.
        let base: i64 = conn.query_row(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM notes WHERE book_id = ?1",
            params![&book_id],
            |row| row.get(0),
        )?;
        let loose: Vec<String> = conn
            .prepare(
                "SELECT id FROM notes WHERE workspace_id = ?1 AND book_id IS NULL AND deleted_at = '' \
                 ORDER BY sort_order, created_at",
            )?
            .query_map(params![&workspace_id], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (offset, note_id) in loose.iter().enumerate() {
            // `updated_at` untouched: this is filing, and a migration must not make every note in
            // the workspace look as though it was edited the day the user upgraded.
            conn.execute(
                "UPDATE notes SET book_id = ?2, sort_order = ?3 WHERE id = ?1",
                params![note_id, &book_id, base + offset as i64],
            )?;
        }
    }
    Ok(())
}

/// Files the bench's existing shells into a tab.
///
/// The bench shipped flat — a list of terminals, one on screen at a time — and gained tabs and
/// panes in the release after. Every row written before that names no tab, and a shell filed under
/// no tab is a shell that has vanished: the bench draws tabs, and it would draw none.
///
/// So the backfill is not optional and is not a tidy-up. Rows with an empty `tab_id` are gathered
/// into one tab per workspace, in the order they were created — which is the arrangement they
/// already had, since a flat bench *is* a single tab of stacked panes with only one showing.
fn add_tab_to_workspace_terminals(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "workspace_terminals")? {
        return Ok(());
    }
    if !has_column(conn, "workspace_terminals", "tab_id")? {
        conn.execute_batch("ALTER TABLE workspace_terminals ADD COLUMN tab_id TEXT NOT NULL DEFAULT '';")?;
    }

    let orphaned: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT DISTINCT workspace_id FROM workspace_terminals WHERE tab_id = ''",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.collect::<rusqlite::Result<Vec<String>>>()?
    };

    for workspace_id in orphaned {
        let tab_id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO workspace_bench_tabs (id, workspace_id, title, layout, sort_order, created_at)
             VALUES (?1, ?2, '', '', 0, ?3)",
            rusqlite::params![tab_id, workspace_id, crate::db::queries::now()],
        )?;
        // No `layout` written: an empty one means "lay these out however you like", and the
        // frontend builds a default arrangement from whichever terminals name the tab. Inventing a
        // tree here would mean this file knowing the shape of something it otherwise only stores.
        conn.execute(
            "UPDATE workspace_terminals SET tab_id = ?2 WHERE workspace_id = ?1 AND tab_id = ''",
            rusqlite::params![workspace_id, tab_id],
        )?;
    }
    Ok(())
}

/// Rewrites `projects.ado_org` to the spelling the organisation was connected under.
///
/// Auto-linking matched a remote against the connected organisations case-insensitively and then
/// stored the spelling from the *git remote URL*, so a repository could end up naming `myorg` while
/// Settings had `MyOrg`. Nothing noticed until a token was needed: the PAT was filed under the
/// typed spelling, the lookup asked for the detected one, and the pull-request list reported "No
/// Azure DevOps token saved" for an organisation that was plainly connected.
///
/// The key is case-folded now (`secrets::ado_pat_key`), which stops it happening again — but only
/// for what the two sides *ask* for. This is the other half: the rows already written. Pure data,
/// no credential is read here; it runs at open, where a Keychain prompt would be unwelcome and is
/// not needed.
///
/// Only spellings that differ by case are touched, and only where a connection matches. An org with
/// no connection is left exactly as it is — that is a repository pointing at somewhere the user has
/// not set up, and rewriting it would invent a link.
pub(crate) fn align_project_ado_org_with_connections(conn: &Connection) -> rusqlite::Result<()> {
    let raw: Option<String> = conn
        .query_row("SELECT value FROM app_settings WHERE key = 'ado_connections'", [], |row| {
            row.get(0)
        })
        .optional()?;
    let Some(raw) = raw else { return Ok(()) };
    let Ok(serde_json::Value::Array(items)) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return Ok(());
    };

    for item in items {
        let Some(org) = item.get("org").and_then(serde_json::Value::as_str) else { continue };
        let org = org.trim();
        if org.is_empty() {
            continue;
        }
        // `= ?2 COLLATE NOCASE` and `<> ?2` together: the rows that name this organisation in some
        // other case, and only those. A row already spelled correctly is not rewritten, so this is
        // a no-op on every install that never had the mismatch.
        conn.execute(
            "UPDATE projects SET ado_org = ?1
             WHERE ado_org IS NOT NULL AND ado_org = ?2 COLLATE NOCASE AND ado_org <> ?2",
            (org, org),
        )?;
    }
    Ok(())
}

/// Connections gained folders, the way hosts already had them.
///
/// The empty default is the whole migration: every connection that existed before this is
/// ungrouped, which is the bucket the tree already draws first — so a database upgraded here looks
/// exactly as it did, with one empty folder list beside it. `db_groups` needs no backfill for the
/// same reason it exists at all: it records only the folders a user makes.
fn add_group_name_to_db_connections(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "db_connections")? && !has_column(conn, "db_connections", "group_name")? {
        conn.execute_batch(
            "ALTER TABLE db_connections ADD COLUMN group_name TEXT NOT NULL DEFAULT '';",
        )?;
    }
    Ok(())
}

/// A note book, an API collection, a database connection and a connection group can now be
/// *global* — on every workspace's shelf rather than only the one they were made in.
///
/// The default is the whole migration: `'workspace'` is what every existing row already was, so an
/// upgraded database shows exactly what it showed before. Nothing is backfilled and nothing moves.
///
/// Five tables, not three. `notes` is here because `notes.scope` is denormalised from its book —
/// see that column's comment for the property it buys and the three writers that owe it. `db_groups`
/// is here because a group whose members went global while it did not renders as an empty folder.
///
/// What is deliberately *not* here: `api_environments`, `api_history`, `api_cookies` and
/// `db_query_history` stay workspace-scoped. A global collection uses the current workspace's
/// environment and files its history there, which is the right reading of "global" — the
/// collection is shared, the run is local.
fn add_scope_to_scoped_tables(conn: &Connection) -> rusqlite::Result<()> {
    for table in ["note_books", "notes", "api_collections", "db_connections", "db_groups"] {
        if table_exists(conn, table)? && !has_column(conn, table, "scope")? {
            conn.execute_batch(&format!(
                "ALTER TABLE {table} ADD COLUMN scope TEXT NOT NULL DEFAULT 'workspace';"
            ))?;
        }
    }
    Ok(())
}

/// Diagrams gained a working tree to mirror, and folders gained the repository they collect.
///
/// Three columns, all defaulting to the empty string, and the default is the whole migration: every
/// diagram that already exists was made in the app and stays that way. Only a row whose
/// `origin_path` is non-empty is a bridge, and nothing writes one except `link_file`.
/// Services learned their own ports, and `none` stopped being the default gate.
///
/// Two changes that only make sense together, which is why they share the one-time trigger of the
/// column appearing. `detected_ports` is where the supervisor writes what a service was seen
/// listening on. And every row that said `none` said it because it was the default, whose label
/// promised "the command finishes" while the executor treated it as "ready the instant it starts" —
/// so no row holding it chose it. They become `auto`, which is what a default was meant to be.
/// Guarded by the column so a `none` somebody picks from now on is left alone.
fn add_detected_ports_to_services(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "services")? && !has_column(conn, "services", "detected_ports")? {
        conn.execute_batch(
            "ALTER TABLE services ADD COLUMN detected_ports TEXT NOT NULL DEFAULT '[]';
             UPDATE services SET ready_kind = 'auto' WHERE ready_kind = 'none';",
        )?;
    }
    Ok(())
}

/// Services learned to load `.env` files: a JSON array of paths relative to the working folder,
/// read at every start — see `services::envfile`. Empty for every existing row, which is exactly
/// how they ran before.
fn add_env_files_to_services(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "services")? && !has_column(conn, "services", "env_files")? {
        conn.execute_batch("ALTER TABLE services ADD COLUMN env_files TEXT NOT NULL DEFAULT '[]';")?;
    }
    Ok(())
}

/// Gives an already-created `chat_conversations` its `unread` column.
fn add_unread_to_chat_conversations(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "chat_conversations")? && !has_column(conn, "chat_conversations", "unread")? {
        conn.execute_batch("ALTER TABLE chat_conversations ADD COLUMN unread INTEGER NOT NULL DEFAULT 0;")?;
    }
    Ok(())
}

/// Gives an already-created `chat_groups` its `instructions` column.
///
/// Folders shipped before they became projects. Same belt-and-braces as the two migrations beside
/// it: the column is in the `CREATE TABLE` above too, so this is a no-op on a fresh database.
fn add_instructions_to_chat_groups(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "chat_groups")? && !has_column(conn, "chat_groups", "instructions")? {
        conn.execute_batch("ALTER TABLE chat_groups ADD COLUMN instructions TEXT NOT NULL DEFAULT '';")?;
    }
    Ok(())
}

/// Gives an already-created `chat_conversations` its `group_id` column.
///
/// Same belt-and-braces as the `effort` migration beside it, and needed for the same reason: the
/// chat workspace shipped before folders did, so there are databases with conversations in them and
/// nowhere to record which folder each belongs to.
fn add_groups_to_chat_conversations(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "chat_conversations")? && !has_column(conn, "chat_conversations", "group_id")? {
        // No `REFERENCES` clause on the ALTER: SQLite cannot add a column with a foreign key to an
        // existing table, and re-creating the table to gain one would mean copying every row and
        // every conversation's messages behind it. The constraint therefore holds on databases
        // created from the schema above, and on upgraded ones the same rule is enforced by
        // `delete_group`, which clears the column before removing the row. That asymmetry is worth
        // stating rather than discovering: the cascade rule lives in two places here.
        conn.execute_batch("ALTER TABLE chat_conversations ADD COLUMN group_id TEXT;")?;
    }
    Ok(())
}

/// Gives an already-created `chat_conversations` its `effort` column.
///
/// The column is in the `CREATE TABLE` above too, so a fresh database gets it there and this is a
/// no-op — the same belt-and-braces the other additive migrations in this file use, and for the
/// same reason: the two statements must not be able to disagree about the default.
///
/// It needs to exist at all because the chat workspace shipped before the reasoning control did,
/// so there are databases in the wild with conversations in them and no column to hold a level.
/// Gives an already-created `chat_groups` its `pinned_at` and `archived_at`.
///
/// Additive and nullable, so every folder that existed before this is neither pinned nor archived —
/// which is exactly what it was.
fn add_state_to_chat_groups(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "chat_groups")? {
        return Ok(());
    }
    if !has_column(conn, "chat_groups", "pinned_at")? {
        conn.execute_batch("ALTER TABLE chat_groups ADD COLUMN pinned_at TEXT;")?;
    }
    if !has_column(conn, "chat_groups", "archived_at")? {
        conn.execute_batch("ALTER TABLE chat_groups ADD COLUMN archived_at TEXT;")?;
    }
    Ok(())
}

fn add_outputs_to_chat_messages(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "chat_messages")? && !has_column(conn, "chat_messages", "outputs")? {
        conn.execute_batch("ALTER TABLE chat_messages ADD COLUMN outputs TEXT;")?;
    }
    Ok(())
}

/// Gives an already-created `chat_conversations` the two compaction columns.
///
/// Additive, and the defaults are the pre-compaction state exactly: every conversation that existed
/// before this has no summary and no cut, which is what an empty string and a NULL say. Nothing
/// re-reads or rewrites a transcript here — compacting is a turn the user asks for, never a
/// migration.
fn add_compaction_to_chat_conversations(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "chat_conversations")? {
        return Ok(());
    }
    if !has_column(conn, "chat_conversations", "compacted_summary")? {
        conn.execute_batch(
            "ALTER TABLE chat_conversations ADD COLUMN compacted_summary TEXT NOT NULL DEFAULT '';",
        )?;
    }
    if !has_column(conn, "chat_conversations", "compacted_through_turn")? {
        conn.execute_batch(
            "ALTER TABLE chat_conversations ADD COLUMN compacted_through_turn INTEGER;",
        )?;
    }
    // Nullable with no default, and the null is the meaning: a conversation that ran every one of
    // its turns before this column existed has no reported figure, and zero would be a lie the
    // meter would draw as an empty gauge on a thread with thirty turns in it.
    if !has_column(conn, "chat_conversations", "context_tokens")? {
        conn.execute_batch("ALTER TABLE chat_conversations ADD COLUMN context_tokens INTEGER;")?;
    }
    // Empty is off, which is what every conversation that existed before this was.
    if !has_column(conn, "chat_conversations", "caveman_level")? {
        conn.execute_batch(
            "ALTER TABLE chat_conversations ADD COLUMN caveman_level TEXT NOT NULL DEFAULT '';",
        )?;
    }
    // Empty is "no overrides" — every MCP server at its engine's default, which is what every
    // conversation that existed before this ran with.
    if !has_column(conn, "chat_conversations", "mcp_overrides")? {
        conn.execute_batch(
            "ALTER TABLE chat_conversations ADD COLUMN mcp_overrides TEXT NOT NULL DEFAULT '';",
        )?;
    }
    Ok(())
}

/// Gives an already-created `diagram_folders` its `app` column — every folder before it is Diagramas'.
fn add_app_to_diagram_folders(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "diagram_folders")? && !has_column(conn, "diagram_folders", "app")? {
        conn.execute_batch("ALTER TABLE diagram_folders ADD COLUMN app TEXT NOT NULL DEFAULT '';")?;
    }
    Ok(())
}

/// Gives an already-created `chat_conversations` its `effort` column.
fn add_effort_to_chat_conversations(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "chat_conversations")? && !has_column(conn, "chat_conversations", "effort")? {
        conn.execute_batch("ALTER TABLE chat_conversations ADD COLUMN effort TEXT NOT NULL DEFAULT '';")?;
    }
    Ok(())
}

///
/// The columns are also in the `CREATE TABLE` above, so a fresh database gets them there and this
/// is a no-op on it — the same belt-and-braces `add_scope_to_scoped_tables` uses, and for the same
/// reason: the two statements must not be able to disagree about the default.
fn add_repo_origin_to_diagrams(conn: &Connection) -> rusqlite::Result<()> {
    for (table, column) in [
        ("diagrams", "origin_project_id"),
        ("diagrams", "origin_path"),
        ("diagram_folders", "origin_project_id"),
    ] {
        if table_exists(conn, table)? && !has_column(conn, table, column)? {
            conn.execute_batch(&format!(
                "ALTER TABLE {table} ADD COLUMN {column} TEXT NOT NULL DEFAULT '';"
            ))?;
        }
    }
    // After the columns, never before: on an upgraded database the index is created against a
    // table that has only just gained the pair it is built on.
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_diagrams_origin \
         ON diagrams (origin_project_id, origin_path) WHERE origin_path <> '';",
    )?;
    Ok(())
}

/// A story set gained the board it publishes to, and a published story gained the name that board
/// calls it by.
///
/// Both default to the empty string, and that is the whole migration: an empty `board_provider`
/// reads as Azure — which is what every existing set was — and an empty `work_item_key` reads as "no
/// key", which is true of every Azure work item, since there the id *is* the name.
///
/// Deliberately no new columns for the target itself. `ado_org`, `ado_project` and `work_item_type`
/// already hold three opaque strings the host interprets, and Jira's site, project key and issue
/// type are three opaque strings in exactly the same positions; adding a parallel set would leave
/// two ways to say where a set publishes and one of them wrong. The Azure-only pair (`area_path`,
/// `iteration_path`) simply stays empty on a Jira target, and the panel doesn't offer it.
fn add_board_provider_to_stories(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "story_batches")? && !has_column(conn, "story_batches", "board_provider")? {
        conn.execute_batch(
            "ALTER TABLE story_batches ADD COLUMN board_provider TEXT NOT NULL DEFAULT '';",
        )?;
    }
    if table_exists(conn, "story_drafts")? && !has_column(conn, "story_drafts", "work_item_key")? {
        conn.execute_batch(
            "ALTER TABLE story_drafts ADD COLUMN work_item_key TEXT NOT NULL DEFAULT '';",
        )?;
    }
    Ok(())
}

/// Tasks and chains gained the two columns the task tree is built out of: the folder they are filed
/// under, and whether they sit in the pinned section.
///
/// Both are organisation, not run state — nothing in the scheduler or in a turn reads them — which
/// is why they default to "unset" and why there is no backfill to write: a database that predates
/// folders has everything filed nowhere, and that is exactly what an empty `agent_project_id` and
/// an unpinned flag already say.
fn add_grouping_to_agent_tasks(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "agent_tasks")? {
        return Ok(());
    }
    if !has_column(conn, "agent_tasks", "agent_project_id")? {
        conn.execute_batch(
            "ALTER TABLE agent_tasks ADD COLUMN agent_project_id TEXT NOT NULL DEFAULT '';",
        )?;
    }
    if !has_column(conn, "agent_tasks", "pinned")? {
        conn.execute_batch("ALTER TABLE agent_tasks ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;")?;
    }
    Ok(())
}

/// A task may run in a linked worktree of its own, so two tasks in one repository never edit the
/// same files. Empty for every existing task: they ran in the repository's working copy and keep
/// doing so.
/// The state a published story's item has on its board, as last read back — the batch shows which
/// stories the team has started or finished without opening the board.
fn add_board_state_to_story_drafts(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "story_drafts")? {
        return Ok(());
    }
    for column in ["board_state", "board_state_at", "origin", "edited_at"] {
        if !has_column(conn, "story_drafts", column)? {
            conn.execute_batch(&format!("ALTER TABLE story_drafts ADD COLUMN {column} TEXT NOT NULL DEFAULT '';"))?;
        }
    }
    Ok(())
}

/// Indexes for the histories every chat turn and every panel open reads by scope. Without them
/// each turn's `COUNT(*) … WHERE project_id AND session_id`, each conversation load and each page of
/// past reviews was a full scan — of tables that only grow — under the one database lock.
fn add_history_indexes(conn: &Connection) -> rusqlite::Result<()> {
    for (table, sql) in [
        ("activity_log", "CREATE INDEX IF NOT EXISTS idx_activity_log_session ON activity_log (project_id, session_id, created_at)"),
        ("job_history", "CREATE INDEX IF NOT EXISTS idx_job_history_project ON job_history (project_id, created_at)"),
        ("workspace_activity", "CREATE INDEX IF NOT EXISTS idx_workspace_activity_ws ON workspace_activity (workspace_id, created_at)"),
    ] {
        if table_exists(conn, table)? {
            conn.execute_batch(sql)?;
        }
    }
    Ok(())
}

/// What the Agents view plans work with (priority, due date, labels, archived) and what a task's
/// turns have cost. The cost is summed on the row as each turn finishes rather than read from
/// `ai_usage`, which forgets after thirty days and has no idea which task a turn belonged to.
fn add_planning_to_agent_tasks(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "agent_tasks")? {
        return Ok(());
    }
    for (column, definition) in [
        // 0 none, 1 low, 2 medium, 3 high.
        ("priority", "INTEGER NOT NULL DEFAULT 0"),
        // `YYYY-MM-DD`, or empty.
        ("due_date", "TEXT NOT NULL DEFAULT ''"),
        // A JSON array of strings.
        ("labels", "TEXT NOT NULL DEFAULT '[]'"),
        ("archived", "INTEGER NOT NULL DEFAULT 0"),
        ("input_tokens", "INTEGER NOT NULL DEFAULT 0"),
        ("output_tokens", "INTEGER NOT NULL DEFAULT 0"),
        ("cost_usd", "REAL NOT NULL DEFAULT 0"),
        // Turns whose engine reported a price — "no price" is not "free".
        ("costed_turns", "INTEGER NOT NULL DEFAULT 0"),
    ] {
        if !has_column(conn, "agent_tasks", column)? {
            conn.execute_batch(&format!("ALTER TABLE agent_tasks ADD COLUMN {column} {definition};"))?;
        }
    }
    Ok(())
}

fn add_worktree_to_agent_tasks(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "agent_tasks")? {
        return Ok(());
    }
    if !has_column(conn, "agent_tasks", "worktree_path")? {
        conn.execute_batch("ALTER TABLE agent_tasks ADD COLUMN worktree_path TEXT NOT NULL DEFAULT '';")?;
    }
    if !has_column(conn, "agent_tasks", "worktree_branch")? {
        conn.execute_batch("ALTER TABLE agent_tasks ADD COLUMN worktree_branch TEXT NOT NULL DEFAULT '';")?;
    }
    Ok(())
}

/// The chain half of [`add_grouping_to_agent_tasks`] — see its comment for why neither needs a
/// backfill.
fn add_grouping_to_agent_chains(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "agent_chains")? {
        return Ok(());
    }
    if !has_column(conn, "agent_chains", "agent_project_id")? {
        conn.execute_batch(
            "ALTER TABLE agent_chains ADD COLUMN agent_project_id TEXT NOT NULL DEFAULT '';",
        )?;
    }
    if !has_column(conn, "agent_chains", "pinned")? {
        conn.execute_batch("ALTER TABLE agent_chains ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;")?;
    }
    // Seeded at 0 rather than at `step_count`: an existing plan is not a plan that has already
    // used up its budget, and every one of them is linear anyway — the counter only starts
    // mattering the first time a step is authored with a backward `on_fail`.
    if !has_column(conn, "agent_chains", "dispatches")? {
        conn.execute_batch("ALTER TABLE agent_chains ADD COLUMN dispatches INTEGER NOT NULL DEFAULT 0;")?;
    }
    Ok(())
}

/// When a chain parked on its engine (out of quota, signed out, CLI missing) should carry on by
/// itself — seconds since the epoch, `0` for "when the user says so", which is every existing row.
fn add_resume_at_to_agent_chains(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "agent_chains")? && !has_column(conn, "agent_chains", "resume_at")? {
        conn.execute_batch("ALTER TABLE agent_chains ADD COLUMN resume_at INTEGER NOT NULL DEFAULT 0;")?;
    }
    Ok(())
}

/// The version tag of the wiki page a document was last read from or written to — what its next
/// publish sends as `If-Match`, so a page somebody edited in the meantime refuses the write instead
/// of losing that edit. Empty for every existing row: never imported, or published before this, so
/// the first publish asks rather than assumes (see `boards::azure::put_wiki_page`).
fn add_wiki_etag_to_doc_pages(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "doc_pages")? && !has_column(conn, "doc_pages", "wiki_etag")? {
        conn.execute_batch("ALTER TABLE doc_pages ADD COLUMN wiki_etag TEXT NOT NULL DEFAULT '';")?;
    }
    if table_exists(conn, "doc_pages")? && !has_column(conn, "doc_pages", "wiki_hash")? {
        conn.execute_batch("ALTER TABLE doc_pages ADD COLUMN wiki_hash TEXT NOT NULL DEFAULT '';")?;
    }
    Ok(())
}

/// The running cost each CLI session last reported, so a resumed run is billed only for what it
/// added — see `ai_usage::run_cost`. One row per session, forgotten after
/// `ai_usage::SESSION_COST_KEEP_DAYS` without a resume.
fn add_ai_session_costs(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS ai_session_costs (
            provider    TEXT NOT NULL,
            session_id  TEXT NOT NULL,
            total_usd   REAL NOT NULL,
            updated_at  TEXT NOT NULL,
            PRIMARY KEY (provider, session_id)
        );",
    )
}

/// Codi's memory of the session under way (`codi::memory`): each order and answer, what it went to
/// find out in the background, and the summary older entries were folded into. One session at a
/// time — the rows of any other are a session that ended (its window closed, the app quit) and are
/// deleted when the next begins.
fn add_codi_memory(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS codi_memory (
            id       INTEGER PRIMARY KEY AUTOINCREMENT,
            session  TEXT NOT NULL,
            at       INTEGER NOT NULL,
            kind     TEXT NOT NULL,
            said     TEXT NOT NULL DEFAULT '',
            answer   TEXT NOT NULL DEFAULT '',
            actions  TEXT NOT NULL DEFAULT '',
            folded   INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS codi_memory_session ON codi_memory(session, id);",
    )
}

/// What Codi remembers from one session to the next (`codi::recollections`): one short text a
/// session that ended, with its vector in the local embedding space it was written in (`space`, empty
/// with none — found by its words then).
fn add_codi_recollections(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS codi_recollections (
            id      INTEGER PRIMARY KEY AUTOINCREMENT,
            at      INTEGER NOT NULL,
            text    TEXT NOT NULL,
            space   TEXT NOT NULL DEFAULT '',
            vector  BLOB NOT NULL DEFAULT x''
        );
        CREATE INDEX IF NOT EXISTS codi_recollections_at ON codi_recollections(at);",
    )
}

/// What the engines have spent, one row per finished run that reported it.
///
/// Global on purpose — no `workspace_id`, no `project_id`. Consumption belongs to the *account* the
/// CLI is logged into, and a meter split by whichever folder happened to be open would answer a
/// question nobody asks of a status bar. It is also why there is no foreign key: nothing here
/// should disappear because a repository was removed.
///
/// `has_cost` is separate from `cost_usd` because zero is a real value and "the CLI did not say" is
/// not zero. Folding the two would report an engine that never prints a price as free.
fn add_ai_usage(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS ai_usage (
            id                 TEXT PRIMARY KEY,
            provider           TEXT NOT NULL,
            -- The model the CLI said it ran, falling back to the one that was forced. May be empty
            -- when neither was known, which is a real state: the CLI picked for itself and did not
            -- report it.
            model              TEXT NOT NULL DEFAULT '',
            -- Which feature spent it: 'chat', 'inline', 'review-pr', 'stories', 'commit', … See
            -- `ai::AiTaskLabel`. Empty only on rows written before this column existed — a meter
            -- that cannot say *what* was counted cannot be checked for gaps, which is the one
            -- question anybody actually asks of it.
            task               TEXT NOT NULL DEFAULT '',
            input_tokens       INTEGER NOT NULL DEFAULT 0,
            output_tokens      INTEGER NOT NULL DEFAULT 0,
            -- Prompt tokens served from the provider's cache, kept apart from `input_tokens`
            -- because they are the cheap ones and a merged total reads as several times the work.
            cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
            cache_write_tokens INTEGER NOT NULL DEFAULT 0,
            cost_usd           REAL NOT NULL DEFAULT 0,
            has_cost           INTEGER NOT NULL DEFAULT 0,
            created_at         TEXT NOT NULL
         );
         -- Every read of this table is 'since a timestamp, grouped by provider', and every write is
         -- an append at the newest end.
         CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage(created_at);
         CREATE INDEX IF NOT EXISTS idx_ai_usage_provider ON ai_usage(provider, created_at);",
    )?;
    // What the app itself sent, by kind of block, a day at a time — read beside the spend above.
    crate::ai_sent::create_table(conn)?;
    // How each checked turn ended, by CodeFlow's own checks (`harness::outcomes`).
    crate::harness::outcomes::create_table(conn)?;
    add_task_to_ai_usage(conn)
}

/// Which feature each recorded run belongs to.
///
/// Added late: the table shipped knowing only *which engine* spent the tokens, which is enough for
/// a status-bar total and useless for the question that follows it — "is my PR review being counted
/// at all?". Without this the only way to answer was to reason about the call graph. Rows written
/// before it keep an empty task and read as "unknown", which is honest: nothing recorded what they
/// were.
fn add_task_to_ai_usage(conn: &Connection) -> rusqlite::Result<()> {
    if has_column(conn, "ai_usage", "task")? {
        return Ok(());
    }
    conn.execute_batch("ALTER TABLE ai_usage ADD COLUMN task TEXT NOT NULL DEFAULT '';")
}

/// A chain stopped being about one repository.
///
/// Three things at once, because they are one change: the set of repositories a chain works across
/// (`agent_chain_repos`), which repository each individual step runs in
/// (`agent_chain_steps.project_id`), and — since the first user of both is the story realizer — the
/// work item a chain can be built from.
///
/// `agent_chains.project_id` deliberately stays, and stays the **first** repository of the set.
/// Everything that scopes a chain to a workspace does it by joining `projects` through that column
/// (see [`queries::list_agent_chains`]), and a chain whose primary repository is deleted should
/// still go with it — which is exactly what the existing `ON DELETE CASCADE` already says.
///
/// The backfill is what keeps every chain written before this identical to what it was: one row in
/// `agent_chain_repos` naming its own repository, and every step pointed at that same repository.
/// A step's `project_id` is never empty after this, which is what lets the scheduler read it
/// without a fallback branch.
fn add_repos_to_agent_chains(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "agent_chains")? {
        return Ok(());
    }

    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS agent_chain_repos (
            chain_id   TEXT NOT NULL REFERENCES agent_chains(id) ON DELETE CASCADE,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            -- The order the user picked them in. Position 0 is the chain's own `project_id`, and
            -- the dialog offers it as the default for a step that names no repository.
            position   INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (chain_id, project_id)
         );
         CREATE INDEX IF NOT EXISTS idx_agent_chain_repos_chain
            ON agent_chain_repos(chain_id, position);",
    )?;

    for (column, ddl) in [
        ("kind", "ALTER TABLE agent_chains ADD COLUMN kind TEXT NOT NULL DEFAULT 'chain';"),
        (
            "work_item_provider",
            "ALTER TABLE agent_chains ADD COLUMN work_item_provider TEXT NOT NULL DEFAULT '';",
        ),
        ("work_item_org", "ALTER TABLE agent_chains ADD COLUMN work_item_org TEXT NOT NULL DEFAULT '';"),
        ("work_item_id", "ALTER TABLE agent_chains ADD COLUMN work_item_id INTEGER NOT NULL DEFAULT 0;"),
        ("work_item_key", "ALTER TABLE agent_chains ADD COLUMN work_item_key TEXT NOT NULL DEFAULT '';"),
        ("work_item_url", "ALTER TABLE agent_chains ADD COLUMN work_item_url TEXT NOT NULL DEFAULT '';"),
        (
            "work_item_title",
            "ALTER TABLE agent_chains ADD COLUMN work_item_title TEXT NOT NULL DEFAULT '';",
        ),
    ] {
        if !has_column(conn, "agent_chains", column)? {
            conn.execute_batch(ddl)?;
        }
    }

    // Every chain that existed before this works across exactly the one repository it names.
    conn.execute(
        "INSERT OR IGNORE INTO agent_chain_repos (chain_id, project_id, position)
         SELECT id, project_id, 0 FROM agent_chains",
        [],
    )?;

    if table_exists(conn, "agent_chain_steps")? {
        if !has_column(conn, "agent_chain_steps", "project_id")? {
            conn.execute_batch(
                "ALTER TABLE agent_chain_steps ADD COLUMN project_id TEXT NOT NULL DEFAULT '';",
            )?;
        }
        if !has_column(conn, "agent_chain_steps", "phase")? {
            conn.execute_batch("ALTER TABLE agent_chain_steps ADD COLUMN phase TEXT NOT NULL DEFAULT '';")?;
        }
        for (column, ddl) in [
            (
                "check_command",
                "ALTER TABLE workspace_chain_template_steps ADD COLUMN check_command TEXT NOT NULL DEFAULT '';",
            ),
            ("on_pass", "ALTER TABLE workspace_chain_template_steps ADD COLUMN on_pass INTEGER NOT NULL DEFAULT -1;"),
            ("on_fail", "ALTER TABLE workspace_chain_template_steps ADD COLUMN on_fail INTEGER NOT NULL DEFAULT -1;"),
            // A reviewer step's settings as JSON (`ReviewSpec`); empty for an ordinary step.
            ("review", "ALTER TABLE workspace_chain_template_steps ADD COLUMN review TEXT NOT NULL DEFAULT '';"),
        ] {
            if table_exists(conn, "workspace_chain_template_steps")?
                && !has_column(conn, "workspace_chain_template_steps", column)?
            {
                conn.execute_batch(ddl)?;
            }
        }
        // The verdict columns. Every default is the behaviour that existed before them, so a plan
        // authored last month keeps running exactly as it did: no check, pass goes to the next
        // step, fail stops.
        for (column, ddl) in [
            ("check_command", "ALTER TABLE agent_chain_steps ADD COLUMN check_command TEXT NOT NULL DEFAULT '';"),
            ("on_pass", "ALTER TABLE agent_chain_steps ADD COLUMN on_pass INTEGER NOT NULL DEFAULT -1;"),
            ("on_fail", "ALTER TABLE agent_chain_steps ADD COLUMN on_fail INTEGER NOT NULL DEFAULT -1;"),
            ("feedback", "ALTER TABLE agent_chain_steps ADD COLUMN feedback TEXT NOT NULL DEFAULT '';"),
        ] {
            if !has_column(conn, "agent_chain_steps", column)? {
                conn.execute_batch(ddl)?;
            }
        }
        if table_exists(conn, "agent_chain_reviews")? {
            for (column, ddl) in [
                ("protected_paths", "ALTER TABLE agent_chain_reviews ADD COLUMN protected_paths TEXT NOT NULL DEFAULT '';"),
                ("baseline", "ALTER TABLE agent_chain_reviews ADD COLUMN baseline TEXT NOT NULL DEFAULT '';"),
            ] {
                if !has_column(conn, "agent_chain_reviews", column)? {
                    conn.execute_batch(ddl)?;
                }
            }
        }
        // Idempotent and cheap: only the rows still saying nothing, which after the first run is
        // none of them.
        conn.execute(
            "UPDATE agent_chain_steps
                SET project_id = (SELECT c.project_id FROM agent_chains c WHERE c.id = chain_id)
              WHERE project_id = ''",
            [],
        )?;
    }
    Ok(())
}

/// Story batches gained a second repository reference — the one their acceptance criteria are
/// *checked against* — plus the provenance of the last check.
///
/// Kept apart from `project_id` (which records where the source Markdown was read) because the two
/// answer different questions and are routinely different repositories: a backlog derived from a
/// product wiki is validated against the service that implements it.
fn add_verification_to_story_batches(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "story_batches")? {
        return Ok(());
    }
    // Nullable with a NULL default, which is what SQLite requires of an added column that carries
    // a REFERENCES clause.
    if !has_column(conn, "story_batches", "verify_project_id")? {
        conn.execute_batch(
            "ALTER TABLE story_batches ADD COLUMN verify_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;",
        )?;
    }
    for column in ["verify_provider", "verify_model", "verified_at"] {
        if !has_column(conn, "story_batches", column)? {
            conn.execute_batch(&format!(
                "ALTER TABLE story_batches ADD COLUMN {column} TEXT NOT NULL DEFAULT '';"
            ))?;
        }
    }
    Ok(())
}

/// Story batches gained a snapshot of the prompt their last generation actually ran with.
///
/// Neither half of that prompt could be recovered before: the template lives in `workspace_prompts`
/// as a single row per workspace and kind, so tuning the house style — or hitting "restore default",
/// which stores a blank — silently rewrites the provenance of every set already produced with it;
/// and `instructions` is saved on blur from the rail, making it the value the *next* run will use
/// rather than the one the last did.
///
/// Only the two mutable pieces are frozen. The documentation is already immutable in `source_text`,
/// so copying it again would double the largest column in the table (60k characters a batch) to
/// store what is provably identical. Existing rows default to `''` — never snapshotted — and the
/// screen says so instead of passing today's template off as the one that ran.
fn add_prompt_snapshot_to_story_batches(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "story_batches")? {
        return Ok(());
    }
    for column in ["prompt_template", "prompt_instructions", "generated_at"] {
        if !has_column(conn, "story_batches", column)? {
            conn.execute_batch(&format!(
                "ALTER TABLE story_batches ADD COLUMN {column} TEXT NOT NULL DEFAULT '';"
            ))?;
        }
    }
    Ok(())
}

/// Verification went from one repository to a set of them, and the `.feature` destination became its
/// own choice.
///
/// One capability is routinely spread across a service, its BFF and its scheduled jobs, so a
/// criterion checked against a single repository came back `fail` for the wrong reason — the code
/// existed, just not there. The spec file did not follow: a `.feature` copied into every repository
/// of the set is several files that drift, so it keeps pointing at exactly one.
///
/// The old column is left in place rather than dropped. Dropping it would rewrite the table, and a
/// user who opens an older build against the same database would find it missing; migrating the
/// value forward and leaving the column alone costs one unused column and no risk.
fn add_multi_repo_verification_to_story_batches(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "story_batches")? {
        return Ok(());
    }
    if !has_column(conn, "story_batches", "verify_project_ids")? {
        conn.execute_batch(
            "ALTER TABLE story_batches ADD COLUMN verify_project_ids TEXT NOT NULL DEFAULT '[]';",
        )?;
    }
    // Nullable with a NULL default, which is what SQLite requires of an added column carrying a
    // REFERENCES clause.
    if !has_column(conn, "story_batches", "feature_project_id")? {
        conn.execute_batch(
            "ALTER TABLE story_batches ADD COLUMN feature_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;",
        )?;
    }
    if !has_column(conn, "story_batches", "verify_project_id")? {
        return Ok(());
    }

    // Carry the single repository forward as both the one-repository set and the feature
    // destination, which is exactly what it meant. Built in Rust rather than in SQL so the id goes
    // through `serde_json` instead of through string concatenation.
    let rows: Vec<(String, String)> = {
        let mut stmt = conn.prepare(
            "SELECT id, verify_project_id FROM story_batches
             WHERE verify_project_id IS NOT NULL AND verify_project_id <> '' AND verify_project_ids = '[]'",
        )?;
        let mapped = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        mapped.collect::<rusqlite::Result<Vec<_>>>()?
    };
    for (batch_id, project_id) in rows {
        let ids = serde_json::to_string(&vec![project_id.clone()]).unwrap_or_else(|_| "[]".to_string());
        conn.execute(
            "UPDATE story_batches SET verify_project_ids = ?2, feature_project_id = ?3 WHERE id = ?1",
            rusqlite::params![batch_id, ids, project_id],
        )?;
    }
    Ok(())
}

/// Open questions gained answers.
///
/// They were a terminal notice before: the model listed what the documentation left ambiguous, and
/// the only way to act on it was to retype the answer into the free-text instructions box, where
/// nothing recorded which question it settled. Storing the pairs makes the answers part of what the
/// batch knows — every later generation is handed them, and an answer survives the question
/// disappearing from the next run's list.
///
/// Existing rows default to `'[]'`, which is exactly what a batch nobody has answered anything for
/// has.
fn add_question_answers_to_story_batches(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "story_batches")? {
        return Ok(());
    }
    if !has_column(conn, "story_batches", "question_answers")? {
        conn.execute_batch(
            "ALTER TABLE story_batches ADD COLUMN question_answers TEXT NOT NULL DEFAULT '[]';",
        )?;
    }
    Ok(())
}

/// Stories gained the verdicts of "does the code already satisfy this?" — a rolled-up status for
/// the card's badge and one entry per acceptance criterion. Existing rows default to never-checked
/// (`''` / `'[]'`), which is exactly what they are.
fn add_verification_to_story_drafts(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "story_drafts")? {
        return Ok(());
    }
    for (column, default) in [
        ("verify_status", "''"),
        ("verify_summary", "''"),
        ("verify_criteria", "'[]'"),
        ("verified_at", "''"),
    ] {
        if !has_column(conn, "story_drafts", column)? {
            conn.execute_batch(&format!(
                "ALTER TABLE story_drafts ADD COLUMN {column} TEXT NOT NULL DEFAULT {default};"
            ))?;
        }
    }
    Ok(())
}

/// Stories gained an estimate in *hours*, next to the points they already carried.
///
/// Not a replacement for `story_points`: the two answer different questions and Azure keeps both,
/// points for relative sizing on the backlog and Original Estimate for the hours a sprint plans
/// against. `0` — what every existing row gets — is what the publish reads as "leave the field
/// alone", so nothing already written changes shape.
fn add_original_estimate_to_story_drafts(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "story_drafts")? || has_column(conn, "story_drafts", "original_estimate")?
    {
        return Ok(());
    }
    conn.execute_batch(
        "ALTER TABLE story_drafts ADD COLUMN original_estimate REAL NOT NULL DEFAULT 0;",
    )
}

/// Shares created before a project could differ per share. They are all on whatever project was
/// configured at the time, which the frontend still holds as its default — it backfills the column
/// on the next launch rather than the migration guessing a URL it cannot see from here.
fn add_project_url_to_shared_collections(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "api_shared_collections")?
        || has_column(conn, "api_shared_collections", "project_url")?
    {
        return Ok(());
    }
    conn.execute_batch(
        "ALTER TABLE api_shared_collections ADD COLUMN project_url TEXT NOT NULL DEFAULT '';",
    )
}

/// `github_host` records which GitHub server a linked project lives on (github.com or an
/// Enterprise host), so the API base URL and per-host token can be resolved. Added after
/// `github_owner`/`github_repo` — a row with those set but a NULL host defaults to github.com.
fn add_github_host_to_projects(conn: &Connection) -> rusqlite::Result<()> {
    if has_column(conn, "projects", "github_host")? {
        return Ok(());
    }
    conn.execute_batch("ALTER TABLE projects ADD COLUMN github_host TEXT;")
}

/// GitLab's coordinates for a linked project.
///
/// One path column rather than GitHub's owner/repo pair, because GitLab groups nest arbitrarily —
/// `acme/backend/services/auth` is a perfectly ordinary project — so there is no "owner" to split
/// off. That full path is also exactly what the REST API takes (URL-encoded) as its project id, so
/// storing it whole means never having to reassemble it.
fn add_gitlab_columns_to_projects(conn: &Connection) -> rusqlite::Result<()> {
    if !has_column(conn, "projects", "gitlab_project")? {
        conn.execute_batch("ALTER TABLE projects ADD COLUMN gitlab_project TEXT;")?;
    }
    if !has_column(conn, "projects", "gitlab_host")? {
        conn.execute_batch("ALTER TABLE projects ADD COLUMN gitlab_host TEXT;")?;
    }
    Ok(())
}

/// Bitbucket Cloud's coordinates for a linked project: the workspace and the repository slug.
///
/// A pair like GitHub's, because a Bitbucket path is always exactly those two segments — and no host
/// column beside them, because Bitbucket Cloud is one host. Nullable, like every other provider's
/// columns: a project is linked to at most one of them.
fn add_bitbucket_columns_to_projects(conn: &Connection) -> rusqlite::Result<()> {
    if !has_column(conn, "projects", "bitbucket_workspace")? {
        conn.execute_batch("ALTER TABLE projects ADD COLUMN bitbucket_workspace TEXT;")?;
    }
    if !has_column(conn, "projects", "bitbucket_repo")? {
        conn.execute_batch("ALTER TABLE projects ADD COLUMN bitbucket_repo TEXT;")?;
    }
    Ok(())
}

/// `workspace_skills` gained an `enabled` flag so skills can be toggled off (e.g. when not using
/// Claude Code) without deleting them. Existing rows default to enabled — the pre-toggle behavior.
fn add_enabled_to_workspace_skills(conn: &Connection) -> rusqlite::Result<()> {
    if has_column(conn, "workspace_skills", "enabled")? {
        return Ok(());
    }
    conn.execute_batch("ALTER TABLE workspace_skills ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;")
}

/// `workspace_agents` gained a `provider` column so an agent runs on its own provider + model
/// (not just a bare model id). Existing rows default to empty, falling back to the active provider.
fn add_provider_to_workspace_agents(conn: &Connection) -> rusqlite::Result<()> {
    if has_column(conn, "workspace_agents", "provider")? {
        return Ok(());
    }
    conn.execute_batch("ALTER TABLE workspace_agents ADD COLUMN provider TEXT NOT NULL DEFAULT '';")
}

/// `api_collections` gained a `pinned` flag so the ones a workspace lives in sort to the top of
/// the explorer. Existing rows default to unpinned — the pre-flag order, unchanged.
fn add_pinned_to_api_collections(conn: &Connection) -> rusqlite::Result<()> {
    if has_column(conn, "api_collections", "pinned")? {
        return Ok(());
    }
    conn.execute_batch("ALTER TABLE api_collections ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;")
}

/// Folders and environments had only a `created_at`, which made them the two records nothing could
/// order: a backup restore and a pull from a shared workspace both had to guess, and both guessed
/// "the incoming copy wins". That is a silent wrong answer — the local edit disappears — and it is
/// also what made a shared workspace never settle, because a record with no timestamp of its own
/// had to be re-stamped on every push and so looked changed forever.
///
/// Existing rows inherit their `created_at`: it is the only honest thing known about them, and it
/// sorts them below anything edited since.
fn add_updated_at_to_folders_and_environments(conn: &Connection) -> rusqlite::Result<()> {
    for table in ["api_folders", "api_environments"] {
        if has_column(conn, table, "updated_at")? {
            continue;
        }
        conn.execute_batch(&format!(
            "ALTER TABLE {table} ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
             UPDATE {table} SET updated_at = created_at WHERE updated_at = '';"
        ))?;
    }
    Ok(())
}


/// Sharing moved from the workspace to the collection, so a push has to be able to ask for the
/// tombstones of one subtree. Rows written before this column existed get backfilled from whatever
/// still resolves; a request whose collection is long gone keeps `''` and is simply never pushed,
/// which is correct — nobody shares a collection that no longer exists.
fn add_collection_id_to_tombstones(conn: &Connection) -> rusqlite::Result<()> {
    if has_column(conn, "api_tombstones", "collection_id")? {
        return Ok(());
    }
    conn.execute_batch(
        r#"
        ALTER TABLE api_tombstones ADD COLUMN collection_id TEXT NOT NULL DEFAULT '';
        UPDATE api_tombstones SET collection_id = id WHERE kind = 'collection';
        UPDATE api_tombstones
           SET collection_id = COALESCE(
                   (SELECT collection_id FROM api_folders  WHERE api_folders.id  = api_tombstones.id),
                   '')
         WHERE kind = 'folder';
        UPDATE api_tombstones
           SET collection_id = COALESCE(
                   (SELECT collection_id FROM api_requests WHERE api_requests.id = api_tombstones.id),
                   '')
         WHERE kind = 'request';
        "#,
    )
}

/// Every workspace resolves variables against its own "Globals" scope, so each one needs that row
/// before anything reads it. Idempotent and keyed on `is_global` rather than a fixed id, so a
/// user renaming it doesn't cause a duplicate to be seeded on the next launch.
fn ensure_globals_environment(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO api_environments (id, workspace_id, name, variables, is_global, sort_order, created_at)
         SELECT lower(hex(randomblob(16))), w.id, 'Globals', '[]', 1, -1, ?1
         FROM workspaces w
         WHERE NOT EXISTS (
             SELECT 1 FROM api_environments e WHERE e.workspace_id = w.id AND e.is_global = 1
         )",
        rusqlite::params![chrono::Utc::now().to_rfc3339()],
    )?;
    Ok(())
}

/// The `api_*` tables shipped scoped to nothing — one global set of collections, environments,
/// history and cookies. They are now per-workspace, which means a new `workspace_id` column on
/// each of the four roots (folders and requests reach it through their collection).
///
/// SQLite can't add that column in place: `ALTER TABLE ... ADD COLUMN` rejects a `REFERENCES`
/// clause while foreign keys are on, so an in-place add would leave a migrated database without
/// the cascade a fresh one has — a workspace deletion would silently orphan its API rows. So the
/// old tables are moved aside here, the schema batch recreates them in their current shape, and
/// [`migrate_api_tables_finish`] copies the rows across. Splitting it in two is what lets the
/// batch stay the single definition of the schema instead of being duplicated inside a migration.
///
/// `legacy_alter_table` is essential: without it SQLite helpfully rewrites the foreign keys in
/// `api_folders`/`api_requests` to point at `api_collections_legacy`, and the rename silently
/// takes the children with it.
fn migrate_api_tables_begin(conn: &Connection) -> rusqlite::Result<()> {
    let needs_migration = table_exists(conn, "api_collections")?
        && !has_column(conn, "api_collections", "workspace_id")?;
    if !needs_migration {
        return Ok(());
    }
    conn.execute_batch(
        r#"
        PRAGMA foreign_keys = OFF;
        PRAGMA legacy_alter_table = ON;
        -- Dropped rather than carried along: a renamed table keeps its indexes under their old
        -- names, which would collide when the schema batch recreates them.
        DROP INDEX IF EXISTS idx_api_history_time;
        DROP INDEX IF EXISTS idx_api_cookies_key;
        ALTER TABLE api_collections  RENAME TO api_collections_legacy;
        ALTER TABLE api_environments RENAME TO api_environments_legacy;
        ALTER TABLE api_history      RENAME TO api_history_legacy;
        ALTER TABLE api_cookies      RENAME TO api_cookies_legacy;
        PRAGMA legacy_alter_table = OFF;
        "#,
    )
}

/// Second half of [`migrate_api_tables_begin`]: copies the pre-workspace rows into the recreated
/// tables, assigning them all to the oldest workspace — the one a single-workspace user has been
/// working in, which is where they will expect to find their collections.
///
/// If there is no workspace at all the legacy tables are left untouched rather than dropped:
/// there is nowhere to put the rows, and destroying a user's collections to tidy up a migration
/// is not a trade worth making. The next launch after a workspace exists finishes the job.
fn migrate_api_tables_finish(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "api_collections_legacy")? {
        return Ok(());
    }
    let target: Option<String> = conn
        .query_row(
            "SELECT id FROM workspaces ORDER BY sort_order, created_at LIMIT 1",
            [],
            |row| row.get(0),
        )
        .optional()?;
    let Some(workspace_id) = target else {
        return Ok(());
    };

    conn.execute_batch("PRAGMA foreign_keys = OFF;")?;
    let copied = conn.execute(
        "INSERT INTO api_collections
            (id, workspace_id, name, description, auth, pre_script, post_script, variables,
             sort_order, created_at, updated_at)
         SELECT id, ?1, name, description, auth, pre_script, post_script, variables,
                sort_order, created_at, updated_at
         FROM api_collections_legacy",
        rusqlite::params![workspace_id],
    )?;
    // The Globals row is per-workspace now, and `ensure_globals_environment` seeds one for every
    // workspace right after this — carrying the old one over as well would leave two in the
    // workspace that inherits it.
    conn.execute(
        "INSERT INTO api_environments
            (id, workspace_id, name, variables, is_global, sort_order, created_at)
         SELECT id, ?1, name, variables, is_global, sort_order, created_at
         FROM api_environments_legacy WHERE is_global = 0",
        rusqlite::params![workspace_id],
    )?;
    conn.execute(
        "INSERT INTO api_history
            (id, workspace_id, request_id, name, protocol, method, url, status, duration_ms,
             size_bytes, snapshot, created_at)
         SELECT id, ?1, request_id, name, protocol, method, url, status, duration_ms,
                size_bytes, snapshot, created_at
         FROM api_history_legacy",
        rusqlite::params![workspace_id],
    )?;
    conn.execute(
        "INSERT INTO api_cookies
            (id, workspace_id, domain, path, name, value, secure, http_only, expires, updated_at)
         SELECT id, ?1, domain, path, name, value, secure, http_only, expires, updated_at
         FROM api_cookies_legacy",
        rusqlite::params![workspace_id],
    )?;
    conn.execute_batch(
        r#"
        DROP TABLE api_collections_legacy;
        DROP TABLE api_environments_legacy;
        DROP TABLE api_history_legacy;
        DROP TABLE api_cookies_legacy;
        PRAGMA foreign_keys = ON;
        "#,
    )?;
    let _ = copied;
    Ok(())
}

/// Renames the Notes workspace's *folders* to *books*, in place.
///
/// The vocabulary changed after the tables existed but before the feature shipped, so the only
/// databases this ever finds are the ones that ran a development build in between. It still has to
/// exist: the schema batch is all `CREATE … IF NOT EXISTS`, which silently does nothing to a
/// `notes` table that is already there under the old column name — and then
/// `CREATE INDEX … ON notes (book_id, …)` fails on a column nobody renamed, taking the whole
/// launch down with it. That is not a state a user can get out of on their own.
///
/// The awkward case it has to survive is exactly the one that produced the crash: `execute_batch`
/// commits statement by statement, so a launch that died on the index has *already* created an
/// empty `note_books` beside the populated `note_folders`. Dropping the empty one is safe and is
/// what makes a second launch recover rather than repeat the failure.
///
/// Two SQLite behaviours are load-bearing here, and both are the modern defaults:
/// `ALTER TABLE … RENAME TO` rewrites the foreign key in `notes` that points at it, and
/// `RENAME COLUMN` rewrites the indexes that mention it. Neither needs doing by hand.
fn migrate_note_folders_to_books(conn: &Connection) -> rusqlite::Result<()> {
    if table_exists(conn, "note_folders")? {
        // The empty shell a half-finished launch left behind.
        if table_exists(conn, "note_books")? {
            let rows: i64 =
                conn.query_row("SELECT COUNT(*) FROM note_books", [], |row| row.get(0))?;
            if rows == 0 {
                conn.execute_batch("DROP TABLE note_books;")?;
            }
        }
        // If both hold rows this is not a shape we produced, and guessing how to merge them would
        // be worse than leaving them alone: the batch below will keep using `note_books`.
        if !table_exists(conn, "note_books")? {
            conn.execute_batch(
                "DROP INDEX IF EXISTS idx_note_folders_tree;
                 ALTER TABLE note_folders RENAME TO note_books;",
            )?;
        }
    }

    // Independent of the table above: a database could in principle have one renamed and not the
    // other, and each half is separately safe to finish.
    if table_exists(conn, "notes")?
        && has_column(conn, "notes", "folder_id")?
        && !has_column(conn, "notes", "book_id")?
    {
        conn.execute_batch(
            "DROP INDEX IF EXISTS idx_notes_folder;
             ALTER TABLE notes RENAME COLUMN folder_id TO book_id;",
        )?;
    }
    Ok(())
}

pub(crate) fn table_exists(conn: &Connection, name: &str) -> rusqlite::Result<bool> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
            rusqlite::params![name],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false))
}

fn has_column(conn: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name: String = row.get(1)?;
        if name == column {
            return Ok(true);
        }
    }
    Ok(false)
}

/// `review_contexts` used to be scoped per-project (`project_id`); it's now per-workspace.
/// For any database created before this change, re-point each existing row at its project's
/// workspace (rather than just dropping the column, which would silently discard content the
/// user already wrote) and drop the old column.
fn migrate_review_contexts_to_workspace(conn: &Connection) -> rusqlite::Result<()> {
    if !has_column(conn, "review_contexts", "project_id")? {
        return Ok(());
    }
    conn.execute_batch(
        r#"
        ALTER TABLE review_contexts ADD COLUMN workspace_id TEXT;
        UPDATE review_contexts
            SET workspace_id = (SELECT workspace_id FROM projects WHERE projects.id = review_contexts.project_id);
        DELETE FROM review_contexts WHERE workspace_id IS NULL;
        ALTER TABLE review_contexts DROP COLUMN project_id;
        "#,
    )
}

/// The old `workspace_md_files` ("Instructions / .md") was functionally identical to
/// `review_contexts` — both were just named text blocks folded into the review prompt. They're now
/// one concept ("Contexto"), so move any md-file rows into `review_contexts` (name = filename) and
/// drop the old table. No-op on fresh installs where the table never existed.
fn migrate_md_files_into_contexts(conn: &Connection) -> rusqlite::Result<()> {
    let exists: bool = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'workspace_md_files'",
            [],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    if !exists {
        return Ok(());
    }
    conn.execute_batch(
        r#"
        INSERT OR IGNORE INTO review_contexts (id, workspace_id, name, content, enabled, created_at)
            SELECT id, workspace_id, filename, content, enabled, created_at FROM workspace_md_files;
        DROP TABLE workspace_md_files;
        "#,
    )
}

/// Moves any rows from the original per-workspace `workspace_review_standards` table (added
/// earlier in this feature's life) into the generalized `workspace_prompts` table under
/// `kind = 'review_standard'`, then drops the old table. No-op on fresh installs where the old
/// table never existed.
fn migrate_review_standards_into_prompts(conn: &Connection) -> rusqlite::Result<()> {
    let exists: bool = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'workspace_review_standards'",
            [],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    if !exists {
        return Ok(());
    }
    conn.execute_batch(
        r#"
        INSERT OR IGNORE INTO workspace_prompts (workspace_id, kind, content, updated_at)
            SELECT workspace_id, 'review_standard', content, updated_at FROM workspace_review_standards;
        DROP TABLE workspace_review_standards;
        "#,
    )
}

/// Seeds the built-in default of every prompt `kind` into every workspace that doesn't have that
/// row yet — both workspaces created before this feature existed and any created outside
/// `create_workspace` (e.g. an imported DB). Seeding the actual default text (not a blank) means
/// users see and can edit the real methodology/template rather than an empty box.
fn backfill_workspace_prompts(conn: &Connection) -> rusqlite::Result<()> {
    let now = crate::db::queries::now();
    for (kind, default) in crate::db::queries::WORKSPACE_PROMPT_KINDS {
        conn.execute(
            "INSERT INTO workspace_prompts (workspace_id, kind, content, updated_at)
             SELECT w.id, ?1, ?2, ?3 FROM workspaces w
             WHERE NOT EXISTS (
                 SELECT 1 FROM workspace_prompts p WHERE p.workspace_id = w.id AND p.kind = ?1
             )",
            rusqlite::params![kind, default, now],
        )?;
    }
    Ok(())
}

/// Superseded by `workspace_skills` — the old table was never actually used for anything
/// (skills management wasn't implemented yet), so there's no data worth preserving.
fn drop_legacy_installed_skills(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch("DROP TABLE IF EXISTS installed_skills;")
}

/// `activity_log` originally had no `session_id` column — for a database created before
/// conversations were grouped by session, add it (existing rows just become un-groupable
/// single turns, which is fine, there's no old session id to backfill them with).
fn add_session_id_to_activity_log(conn: &Connection) -> rusqlite::Result<()> {
    if has_column(conn, "activity_log", "session_id")? {
        return Ok(());
    }
    conn.execute_batch("ALTER TABLE activity_log ADD COLUMN session_id TEXT;")
}

/// Splits the two meanings `session_id` used to carry.
///
/// `session_id` is now the **conversation** id — minted by the app when a chat starts, stable for
/// its whole life, and the key everything groups by. The engine's own resume token moves here,
/// because it is not a conversation identity: Gemini/agy reports one fixed sentinel for every run
/// (so every chat ever collapsed into a single activity), while the Claude CLI can mint a *new*
/// id on each resumed turn (so one conversation could scatter across several activities). Old
/// rows keep grouping by whatever they stored, which is the best that data supports.
fn add_engine_session_id_to_activity_log(conn: &Connection) -> rusqlite::Result<()> {
    if has_column(conn, "activity_log", "engine_session_id")? {
        return Ok(());
    }
    conn.execute_batch("ALTER TABLE activity_log ADD COLUMN engine_session_id TEXT;")
}

/// What the engine printed while producing this turn (tool calls, progress), as JSON. Lets a
/// finished answer still show *how* it was reached, days later — rows written before this simply
/// have no trace to show.
fn add_trace_to_activity_log(conn: &Connection) -> rusqlite::Result<()> {
    if has_column(conn, "activity_log", "trace")? {
        return Ok(());
    }
    conn.execute_batch("ALTER TABLE activity_log ADD COLUMN trace TEXT;")
}

/// `activity_log` originally didn't record how long a reply took — for a database created before
/// that, add the column (existing rows stay NULL and simply show no timing, which is exactly the
/// pre-change behavior).
fn add_response_time_to_activity_log(conn: &Connection) -> rusqlite::Result<()> {
    if has_column(conn, "activity_log", "response_time_ms")? {
        return Ok(());
    }
    conn.execute_batch("ALTER TABLE activity_log ADD COLUMN response_time_ms INTEGER;")
}

/// Failed turns used not to be recorded at all — for a database created before that, add the flag
/// (every existing row is a successful turn, which is what the `0` default says).
fn add_is_error_to_activity_log(conn: &Connection) -> rusqlite::Result<()> {
    if has_column(conn, "activity_log", "is_error")? {
        return Ok(());
    }
    conn.execute_batch("ALTER TABLE activity_log ADD COLUMN is_error INTEGER NOT NULL DEFAULT 0;")
}

/// Which engine answered a turn — provider, model and CLI version. Recorded per turn because the
/// alternative (reading today's settings when a conversation is reopened) would credit an old
/// answer to whatever engine happens to be configured now. Rows written before this stay NULL and
/// simply show no engine stamp. Added together since they're always written as a set.
fn add_engine_meta_to_activity_log(conn: &Connection) -> rusqlite::Result<()> {
    for column in ["provider", "model", "engine_version"] {
        if !has_column(conn, "activity_log", column)? {
            conn.execute_batch(&format!("ALTER TABLE activity_log ADD COLUMN {column} TEXT;"))?;
        }
    }
    Ok(())
}

/// What a chat turn changed on disk — see `ActivityLogEntry::checkpoint`. Rows written before stay
/// NULL and simply offer no per-turn review.
/// The «Contexto usado» of a turn: what CodeFlow put in front of the engine — see `crate::context`.
fn add_context_to_activity_log(conn: &Connection) -> rusqlite::Result<()> {
    if has_column(conn, "activity_log", "context")? {
        return Ok(());
    }
    conn.execute_batch("ALTER TABLE activity_log ADD COLUMN context TEXT;")
}

fn add_checkpoint_to_activity_log(conn: &Connection) -> rusqlite::Result<()> {
    if has_column(conn, "activity_log", "checkpoint")? {
        return Ok(());
    }
    conn.execute_batch("ALTER TABLE activity_log ADD COLUMN checkpoint TEXT;")
}

/// What a workspace chat's turn changed, per repository: the checkpoint taken before it in each and
/// the files that differ from it — the per-turn review under the answer. A table of its own rather
/// than a column on `chat_messages`, which every chat writes and only this one needs; it goes with
/// its message.
/// The full-text index behind the Notes search: every note's body, tokenised with accents and case
/// folded (`unicode61 remove_diacritics 2`), so «configuracion despliegue» finds a note saying
/// "Configuración del despliegue" — several words, in any order, without their accents.
///
/// Kept by triggers, keyed by the note's id rather than its rowid: a table without an INTEGER
/// PRIMARY KEY may have its rowids renumbered by a VACUUM, and an index keyed on them would then
/// point at the wrong notes. The insert trigger clears the id first, so an `INSERT OR REPLACE`
/// (whose implicit delete fires no trigger) cannot leave a twin behind.
///
/// Derived data: never backed up, and rebuilt here whenever it and the notes disagree on how many
/// rows there are — after a restore, or a database from before the index existed.
fn add_notes_fts(conn: &Connection) -> rusqlite::Result<()> {
    if !table_exists(conn, "notes")? {
        return Ok(());
    }
    conn.execute_batch(
        "CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
             note_id UNINDEXED,
             content,
             tokenize = 'unicode61 remove_diacritics 2'
         );
         CREATE TRIGGER IF NOT EXISTS notes_fts_insert AFTER INSERT ON notes BEGIN
             DELETE FROM notes_fts WHERE note_id = new.id;
             INSERT INTO notes_fts (note_id, content) VALUES (new.id, new.content);
         END;
         CREATE TRIGGER IF NOT EXISTS notes_fts_update AFTER UPDATE OF content ON notes BEGIN
             DELETE FROM notes_fts WHERE note_id = old.id;
             INSERT INTO notes_fts (note_id, content) VALUES (new.id, new.content);
         END;
         CREATE TRIGGER IF NOT EXISTS notes_fts_delete AFTER DELETE ON notes BEGIN
             DELETE FROM notes_fts WHERE note_id = old.id;
         END;",
    )?;
    let notes: i64 = conn.query_row("SELECT COUNT(*) FROM notes", [], |row| row.get(0))?;
    let indexed: i64 = conn.query_row("SELECT COUNT(*) FROM notes_fts", [], |row| row.get(0))?;
    if notes != indexed {
        conn.execute_batch(
            "DELETE FROM notes_fts;
             INSERT INTO notes_fts (note_id, content) SELECT id, content FROM notes;",
        )?;
    }
    Ok(())
}

fn add_chat_turn_checkpoints(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS chat_turn_checkpoints (
            message_id      TEXT PRIMARY KEY REFERENCES chat_messages(id) ON DELETE CASCADE,
            conversation_id TEXT NOT NULL,
            checkpoints     TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chat_turn_checkpoints_conversation ON chat_turn_checkpoints(conversation_id);",
    )
}

/// `job_history` originally had no `custom_label` column — for a database created before
/// renaming was supported, add it (existing rows just have no override, falling back to
/// their auto-derived label, which is exactly the pre-rename behavior).
fn add_custom_label_to_job_history(conn: &Connection) -> rusqlite::Result<()> {
    if has_column(conn, "job_history", "custom_label")? {
        return Ok(());
    }
    conn.execute_batch("ALTER TABLE job_history ADD COLUMN custom_label TEXT;")
}

/// `projects` gained `github_owner`/`github_repo` when GitHub was added alongside Azure DevOps
/// as a PR host — for a database created before that, add the columns (existing rows simply
/// have no GitHub link, exactly the pre-GitHub behavior). Added together since they're always
/// set/cleared as a pair.
fn add_github_columns_to_projects(conn: &Connection) -> rusqlite::Result<()> {
    if !has_column(conn, "projects", "github_owner")? {
        conn.execute_batch("ALTER TABLE projects ADD COLUMN github_owner TEXT;")?;
    }
    if !has_column(conn, "projects", "github_repo")? {
        conn.execute_batch("ALTER TABLE projects ADD COLUMN github_repo TEXT;")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The schema batch as it stood before the `api_*` tables were scoped to a workspace, derived
    /// from the current one so the two can't drift apart: strip the `workspace_id` columns and
    /// un-scope the two indexes that now lead with it.
    fn legacy_schema() -> String {
        let current = include_str!("migrations.rs");
        let start = current.find("PRAGMA foreign_keys = ON;").expect("schema batch");
        let end = current[start..].find("\"#,").expect("end of batch") + start;
        current[start..end]
            .replace(
                "            workspace_id TEXT NOT NULL DEFAULT '' REFERENCES workspaces(id) ON DELETE CASCADE,\n",
                "",
            )
            .replace(
                "ON api_cookies (workspace_id, domain, path, name)",
                "ON api_cookies (domain, path, name)",
            )
            .replace(
                "ON api_history (workspace_id, created_at DESC)",
                "ON api_history (created_at DESC)",
            )
            // Every index over a `workspace_id` this strips has to be patched too, or it is left
            // naming a column that no longer exists. `idx_db_history_time` escapes only because
            // `db_query_history` aligns its column declaration differently and so isn't matched
            // above — which is luck, not design, and the reason this list has to be maintained.
            .replace(
                "ON remote_log (workspace_id, at DESC)",
                "ON remote_log (at DESC)",
            )
            .replace(
                "ON remote_groups (workspace_id, name)",
                "ON remote_groups (name)",
            )
            .replace("ON db_groups (workspace_id, name)", "ON db_groups (name)")
    }

    fn legacy_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(&legacy_schema()).unwrap();
        conn.execute_batch(
            r#"
            INSERT INTO workspaces (id, name, created_at, sort_order) VALUES ('w-old', 'Flow', '2020-01-01', 0);
            INSERT INTO workspaces (id, name, created_at, sort_order) VALUES ('w-new', 'Other', '2021-01-01', 1);
            INSERT INTO api_collections (id, name, created_at, updated_at) VALUES ('c1', 'My API', 't', 't');
            INSERT INTO api_folders (id, collection_id, name, created_at) VALUES ('f1', 'c1', 'Auth', 't');
            INSERT INTO api_requests (id, collection_id, folder_id, name, created_at, updated_at)
                VALUES ('r1', 'c1', 'f1', 'Login', 't', 't');
            INSERT INTO api_environments (id, name, is_global, created_at) VALUES ('e-glob', 'Globals', 1, 't');
            INSERT INTO api_environments (id, name, is_global, created_at) VALUES ('e1', 'Dev', 0, 't');
            INSERT INTO api_history (id, url, created_at) VALUES ('h1', 'https://x', 't');
            INSERT INTO api_cookies (id, domain, path, name, updated_at) VALUES ('k1', 'a.com', '/', 'sid', 't');
            "#,
        )
        .unwrap();
        conn
    }

    fn scalar(conn: &Connection, sql: &str) -> i64 {
        conn.query_row(sql, [], |row| row.get(0)).unwrap()
    }

    #[test]
    fn migrating_a_pre_workspace_database_keeps_every_row_and_reparents_it() {
        let conn = legacy_db();
        run(&conn).unwrap();

        // Content survives, assigned to the oldest workspace.
        assert_eq!(
            scalar(&conn, "SELECT COUNT(*) FROM api_collections WHERE workspace_id = 'w-old'"),
            1
        );
        assert_eq!(scalar(&conn, "SELECT COUNT(*) FROM api_folders"), 1);
        assert_eq!(scalar(&conn, "SELECT COUNT(*) FROM api_requests"), 1);
        assert_eq!(
            scalar(&conn, "SELECT COUNT(*) FROM api_history WHERE workspace_id = 'w-old'"),
            1
        );
        assert_eq!(
            scalar(&conn, "SELECT COUNT(*) FROM api_cookies WHERE workspace_id = 'w-old'"),
            1
        );
        assert_eq!(
            scalar(&conn, "SELECT COUNT(*) FROM api_environments WHERE id = 'e1' AND workspace_id = 'w-old'"),
            1
        );

        // Exactly one Globals per workspace: the legacy one is dropped, not carried over.
        assert_eq!(scalar(&conn, "SELECT COUNT(*) FROM api_environments WHERE is_global = 1"), 2);
        assert_eq!(
            scalar(&conn, "SELECT COUNT(DISTINCT workspace_id) FROM api_environments WHERE is_global = 1"),
            2
        );

        // The children's foreign keys still point at `api_collections`, not at the renamed table —
        // this is what `legacy_alter_table` protects, and it fails loudly if that pragma is lost.
        let folders_sql: String = conn
            .query_row("SELECT sql FROM sqlite_master WHERE name = 'api_folders'", [], |r| r.get(0))
            .unwrap();
        assert!(folders_sql.contains("REFERENCES api_collections(id)"), "{folders_sql}");
        assert!(!folders_sql.contains("legacy"), "{folders_sql}");

        // No leftovers, and deleting the workspace now cascades the whole API tree away.
        assert!(!table_exists(&conn, "api_collections_legacy").unwrap());
        conn.execute_batch("PRAGMA foreign_keys = ON; DELETE FROM workspaces WHERE id = 'w-old';")
            .unwrap();
        assert_eq!(scalar(&conn, "SELECT COUNT(*) FROM api_collections"), 0);
        assert_eq!(scalar(&conn, "SELECT COUNT(*) FROM api_requests"), 0);
        assert_eq!(scalar(&conn, "SELECT COUNT(*) FROM api_cookies"), 0);
    }

    /// The same move through what the app actually runs it in, `db::migrate` — one transaction, in
    /// which the step's own `foreign_keys = OFF` is a no-op, or the run without one that it falls back
    /// to when a step opens a transaction of its own. Either way the children must still point at
    /// `api_collections`. The transactional half is pinned on its own by
    /// `db::tests::a_rename_inside_it_leaves_the_children_pointing_where_they_did`.
    #[test]
    fn the_api_move_survives_the_migration_transaction() {
        let conn = legacy_db();
        crate::db::migrate(&conn, Some(2_000_005)).unwrap();

        for child in ["api_folders", "api_requests"] {
            let sql: String = conn
                .query_row("SELECT sql FROM sqlite_master WHERE name = ?1", [child], |r| r.get(0))
                .unwrap();
            assert!(sql.contains("REFERENCES api_collections(id)"), "{sql}");
            assert!(!sql.contains("legacy"), "{sql}");
        }
        assert_eq!(scalar(&conn, "SELECT COUNT(*) FROM api_requests"), 1);
        assert!(!table_exists(&conn, "api_collections_legacy").unwrap());
        assert_eq!(scalar(&conn, "PRAGMA foreign_keys"), 1);
        assert_eq!(scalar(&conn, "PRAGMA user_version"), 2_000_005);
    }

    fn text(conn: &Connection, sql: &str) -> Option<String> {
        conn.query_row(sql, [], |row| row.get(0)).optional().unwrap()
    }

    /// An install that was running local models on the retired Ollama engine has to come back up on
    /// Cline pointed at the same model — and must not come back up trying to launch a URL.
    #[test]
    fn an_ollama_install_moves_to_cline_without_losing_which_model_it_ran() {
        let conn = Connection::open_in_memory().unwrap();
        run(&conn).unwrap();
        conn.execute_batch(
            r#"
            INSERT OR REPLACE INTO app_settings (key, value) VALUES
                ('ai_provider', 'ollama'),
                ('ai_provider_review', 'claude'),
                ('ai_provider_commit', 'local'),
                ('ollama_model', 'qwen2.5-coder'),
                ('ollama_commit_model', 'llama3.1'),
                ('ollama_binary_path', 'http://localhost:11434');
            INSERT INTO workspaces (id, name, icon, color, sort_order, created_at)
                VALUES ('w1', 'W', 'folder', '#111', 0, 't');
            INSERT INTO workspace_agents (id, workspace_id, name, provider, model, created_at)
                VALUES ('a1', 'w1', 'Dev', 'ollama', 'qwen2.5-coder', 't');
            "#,
        )
        .unwrap();

        run(&conn).unwrap();

        assert_eq!(text(&conn, "SELECT value FROM app_settings WHERE key = 'ai_provider'").as_deref(), Some("cline"));
        // `local` was the same engine under its other id.
        assert_eq!(
            text(&conn, "SELECT value FROM app_settings WHERE key = 'ai_provider_commit'").as_deref(),
            Some("cline")
        );
        // A provider that was never Ollama is left exactly as the user set it.
        assert_eq!(
            text(&conn, "SELECT value FROM app_settings WHERE key = 'ai_provider_review'").as_deref(),
            Some("claude")
        );
        // Same model, same machine — now addressed the way Cline addresses it.
        assert_eq!(
            text(&conn, "SELECT value FROM app_settings WHERE key = 'cline_model'").as_deref(),
            Some("ollama/qwen2.5-coder")
        );
        assert_eq!(
            text(&conn, "SELECT value FROM app_settings WHERE key = 'cline_commit_model'").as_deref(),
            Some("ollama/llama3.1")
        );
        // The endpoint is dropped rather than carried over: it is not a path to any executable, and
        // an engine pointed at it could only fail to launch.
        assert_eq!(text(&conn, "SELECT value FROM app_settings WHERE key = 'ollama_binary_path'"), None);
        assert_eq!(text(&conn, "SELECT value FROM app_settings WHERE key = 'ollama_model'"), None);
        // A pinned agent runs on the new engine, still on its own model.
        assert_eq!(text(&conn, "SELECT provider FROM workspace_agents WHERE id = 'a1'").as_deref(), Some("cline"));
        assert_eq!(
            text(&conn, "SELECT model FROM workspace_agents WHERE id = 'a1'").as_deref(),
            Some("ollama/qwen2.5-coder")
        );

        // Idempotent: a second launch finds nothing left to move and changes nothing.
        run(&conn).unwrap();
        assert_eq!(
            text(&conn, "SELECT value FROM app_settings WHERE key = 'cline_model'").as_deref(),
            Some("ollama/qwen2.5-coder")
        );
    }

    /// A Cline setting the user already has is theirs; the migration only fills gaps.
    #[test]
    fn an_existing_cline_model_is_never_overwritten_by_the_old_ollama_one() {
        let conn = Connection::open_in_memory().unwrap();
        run(&conn).unwrap();
        conn.execute_batch(
            "INSERT OR REPLACE INTO app_settings (key, value) VALUES
                ('cline_model', 'cline/anthropic/claude-sonnet-4-5'),
                ('ollama_model', 'qwen2.5-coder');",
        )
        .unwrap();

        run(&conn).unwrap();

        assert_eq!(
            text(&conn, "SELECT value FROM app_settings WHERE key = 'cline_model'").as_deref(),
            Some("cline/anthropic/claude-sonnet-4-5")
        );
        assert_eq!(text(&conn, "SELECT value FROM app_settings WHERE key = 'ollama_model'"), None);
    }

    #[test]
    fn migration_is_idempotent_and_a_fresh_database_needs_no_migration() {
        let conn = legacy_db();
        run(&conn).unwrap();
        run(&conn).unwrap();
        assert_eq!(scalar(&conn, "SELECT COUNT(*) FROM api_collections"), 1);
        assert_eq!(scalar(&conn, "SELECT COUNT(*) FROM api_environments WHERE is_global = 1"), 2);

        let fresh = Connection::open_in_memory().unwrap();
        run(&fresh).unwrap();
        assert!(has_column(&fresh, "api_collections", "workspace_id").unwrap());
    }

    /// A database with API rows but no workspace has nowhere to put them; the rows must be kept
    /// for a later launch rather than dropped on the floor.
    #[test]
    fn a_database_with_no_workspace_keeps_the_legacy_rows() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(&legacy_schema()).unwrap();
        conn.execute_batch(
            "INSERT INTO api_collections (id, name, created_at, updated_at) VALUES ('c1', 'Kept', 't', 't');",
        )
        .unwrap();
        run(&conn).unwrap();
        assert!(table_exists(&conn, "api_collections_legacy").unwrap());
        assert_eq!(scalar(&conn, "SELECT COUNT(*) FROM api_collections_legacy"), 1);

        // Once a workspace exists, the next launch finishes the job.
        conn.execute_batch(
            "INSERT INTO workspaces (id, name, created_at, sort_order) VALUES ('w1', 'W', 't', 0);",
        )
        .unwrap();
        run(&conn).unwrap();
        assert_eq!(scalar(&conn, "SELECT COUNT(*) FROM api_collections WHERE workspace_id = 'w1'"), 1);
        assert!(!table_exists(&conn, "api_collections_legacy").unwrap());
    }


    /// A database from before the repository bridge gains the three columns and keeps its diagrams.
    ///
    /// The property that matters is the *default*: every diagram an upgraded database already holds
    /// was made in the app, so all three must come up empty — a diagram that came back linked would
    /// start writing a file nobody pointed it at.
    #[test]
    fn an_older_database_gains_the_origin_columns_unlinked() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE diagram_folders (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, \
                 parent_id TEXT, name TEXT NOT NULL, color TEXT NOT NULL DEFAULT '', \
                 sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, \
                 updated_at TEXT NOT NULL);
             CREATE TABLE diagrams (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, \
                 folder_id TEXT, title TEXT NOT NULL DEFAULT '', doc TEXT NOT NULL DEFAULT '', \
                 format TEXT NOT NULL DEFAULT 'mxgraph', thumbnail TEXT NOT NULL DEFAULT '', \
                 tags TEXT NOT NULL DEFAULT '[]', pinned INTEGER NOT NULL DEFAULT 0, \
                 shape_count INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, \
                 created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
             INSERT INTO diagrams (id, workspace_id, title, doc, created_at, updated_at) \
                 VALUES ('d1', 'w1', 'Arquitectura', '<mxfile/>', 't', 't');",
        )
        .unwrap();

        run(&conn).unwrap();

        assert!(has_column(&conn, "diagrams", "origin_project_id").unwrap());
        assert!(has_column(&conn, "diagrams", "origin_path").unwrap());
        assert!(has_column(&conn, "diagram_folders", "origin_project_id").unwrap());
        let (title, project, path): (String, String, String) = conn
            .query_row(
                "SELECT title, origin_project_id, origin_path FROM diagrams WHERE id = 'd1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(title, "Arquitectura", "the drawing survived");
        assert_eq!((project.as_str(), path.as_str()), ("", ""), "and it is nobody's file");

        // Idempotent: the next launch must not try to add them again.
        run(&conn).unwrap();
    }

    /// The crash a development database actually hit: `notes` already existed with `folder_id`, so
    /// the batch's `IF NOT EXISTS` skipped it and the `book_id` index took the launch down.
    #[test]
    fn a_folder_named_notes_database_is_renamed_rather_than_crashing() {
        let conn = Connection::open_in_memory().unwrap();
        run(&conn).unwrap();
        conn.execute_batch(
            r#"
            DELETE FROM workspaces;
            INSERT INTO workspaces (id, name, icon, color, sort_order, created_at)
                VALUES ('w1', 'Flow', 'folder', '#111', 0, '2026-01-01T00:00:00+00:00');
            DROP TABLE notes;
            DROP TABLE note_books;
            CREATE TABLE note_folders (
                id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
                parent_id TEXT REFERENCES note_folders(id) ON DELETE CASCADE, name TEXT NOT NULL,
                color TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL
            );
            CREATE INDEX idx_note_folders_tree ON note_folders (workspace_id, parent_id, sort_order);
            CREATE TABLE notes (
                id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
                folder_id TEXT REFERENCES note_folders(id) ON DELETE SET NULL,
                title TEXT NOT NULL DEFAULT '', content TEXT NOT NULL DEFAULT '',
                excerpt TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]',
                pinned INTEGER NOT NULL DEFAULT 0, word_count INTEGER NOT NULL DEFAULT 0,
                sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
            );
            CREATE INDEX idx_notes_folder ON notes (folder_id, sort_order);
            INSERT INTO note_folders (id, workspace_id, parent_id, name, sort_order, created_at, updated_at)
                VALUES ('f1', 'w1', NULL, 'Runbooks', 0, 't', 't');
            INSERT INTO notes (id, workspace_id, folder_id, title, content, created_at, updated_at)
                VALUES ('n1', 'w1', 'f1', 'Despliegue', 'cuerpo', 't', 't');
            "#,
        )
        .unwrap();

        // The state a crashed launch leaves behind: the new table created, empty, beside the old.
        conn.execute_batch(
            "CREATE TABLE note_books (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL,
             parent_id TEXT, name TEXT NOT NULL, color TEXT NOT NULL DEFAULT '',
             sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);",
        )
        .unwrap();

        run(&conn).unwrap();

        assert!(!table_exists(&conn, "note_folders").unwrap(), "the old table is gone");
        assert!(has_column(&conn, "notes", "book_id").unwrap());
        assert!(!has_column(&conn, "notes", "folder_id").unwrap());
        // And the writing survived the rename, which is the entire point.
        let (book, title): (String, String) = conn
            .query_row("SELECT book_id, title FROM notes WHERE id = 'n1'", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap();
        assert_eq!(book, "f1");
        assert_eq!(title, "Despliegue");
        assert_eq!(scalar(&conn, "SELECT COUNT(*) FROM note_books"), 1);

        // Idempotent: the next launch must not undo or repeat any of it.
        run(&conn).unwrap();
        assert_eq!(scalar(&conn, "SELECT COUNT(*) FROM note_books"), 1);
    }

    /// The spelling in `projects.ado_org` has to be the one the organisation was connected under,
    /// or the PAT lookup asks for a key nobody wrote. Only case differences are rewritten, and only
    /// where a connection matches — a repository pointing at an organisation the user never
    /// connected is left exactly as it is.
    #[test]
    fn project_ado_org_is_aligned_with_the_connected_spelling() {
        let conn = Connection::open_in_memory().unwrap();
        run(&conn).unwrap();
        conn.execute_batch(
            r#"
            DELETE FROM workspaces;
            INSERT INTO workspaces (id, name, icon, color, sort_order, created_at)
                VALUES ('w1', 'Flow', 'folder', '#111', 0, '2026-01-01T00:00:00+00:00');
            INSERT INTO projects (id, workspace_id, name, local_path, ado_org, sort_order, created_at)
                VALUES ('p1', 'w1', 'api', '/tmp/api', 'myorg', 0, '2026-01-01T00:00:00+00:00');
            INSERT INTO projects (id, workspace_id, name, local_path, ado_org, sort_order, created_at)
                VALUES ('p2', 'w1', 'web', '/tmp/web', 'Unconnected', 0, '2026-01-01T00:00:00+00:00');
            INSERT INTO projects (id, workspace_id, name, local_path, sort_order, created_at)
                VALUES ('p3', 'w1', 'plain', '/tmp/plain', 0, '2026-01-01T00:00:00+00:00');
            INSERT OR REPLACE INTO app_settings (key, value)
                VALUES ('ado_connections', '[{"org":"MyOrg"}]');
            "#,
        )
        .unwrap();

        align_project_ado_org_with_connections(&conn).unwrap();

        let org = |id: &str| -> Option<String> {
            conn.query_row("SELECT ado_org FROM projects WHERE id = ?1", [id], |row| row.get(0))
                .unwrap()
        };
        assert_eq!(org("p1").as_deref(), Some("MyOrg"), "the connected spelling wins");
        assert_eq!(org("p2").as_deref(), Some("Unconnected"), "no connection, no rewrite");
        assert_eq!(org("p3"), None, "a project with no Azure link is untouched");
    }

    /// Flows were listed by name until they could be dragged. The first launch with dragging numbers
    /// each list by name — once — so nothing moves; a later launch keeps the order dragged since.
    #[test]
    fn flows_are_numbered_by_name_once_and_a_dragged_order_survives_the_next_launch() {
        let conn = Connection::open_in_memory().unwrap();
        run(&conn).unwrap();
        // A database from before manual order: no index, which is the marker.
        conn.execute_batch(
            "DROP INDEX idx_flows_manual_order;
             DELETE FROM workspaces;
             INSERT INTO workspaces (id, name, icon, color, sort_order, created_at)
                 VALUES ('w1', 'Flow', 'folder', '#111', 0, 't');
             INSERT INTO flow_folders (id, workspace_id, name, sort_order, created_at, updated_at)
                 VALUES ('fz', 'w1', 'Zeta', 0, 't', 't'), ('fa', 'w1', 'alfa', 1, 't', 't');
             INSERT INTO flows (id, workspace_id, folder_id, name, spec, sort_order, created_at, updated_at)
                 VALUES ('r10', 'w1', NULL, 'Flujo 10', '{}', 0, 't', 't'),
                        ('r2', 'w1', NULL, 'flujo 2', '{}', 1, 't', 't'),
                        ('re', 'w1', NULL, 'Éxito', '{}', 2, 't', 't'),
                        ('in', 'w1', 'fz', 'Dentro', '{}', 7, 't', 't');",
        )
        .unwrap();

        seed_manual_flow_order(&conn).unwrap();
        let order = |table: &str, id: &str| -> i64 {
            conn.query_row(&format!("SELECT sort_order FROM {table} WHERE id = ?1"), [id], |row| row.get(0))
                .unwrap()
        };
        assert_eq!((order("flow_folders", "fa"), order("flow_folders", "fz")), (0, 1));
        assert_eq!(
            (order("flows", "re"), order("flows", "r2"), order("flows", "r10")),
            (0, 1, 2),
            "accents folded, case ignored, numbers compared as numbers",
        );
        assert_eq!(order("flows", "in"), 0, "each folder is its own list");

        // Dragged since: the next launch must leave it alone.
        conn.execute_batch("UPDATE flows SET sort_order = 9 WHERE id = 're';").unwrap();
        run(&conn).unwrap();
        assert_eq!(order("flows", "re"), 9);
    }

    #[test]
    fn natural_order_reads_like_a_person_sorts() {
        use std::cmp::Ordering::{Equal, Greater, Less};
        assert_eq!(natural_cmp("Flujo 2", "flujo 10"), Less);
        assert_eq!(natural_cmp("Árbol", "arbol"), Equal);
        assert_eq!(natural_cmp("beta", "Alfa"), Greater);
        assert_eq!(natural_cmp("v007", "v7"), Equal);
        assert_eq!(natural_cmp("Paso", "Paso 1"), Less);
    }
}

/// The local AI platform's own tables — see `crate::model_registry`, `crate::evals`,
/// `crate::experiences`, `crate::ai_memory`, `crate::knowledge`, `crate::tool_gateway` and
/// `crate::learning`.
///
/// `workspace_id` / `project_id` are nullable with a cascading reference: `NULL` is "global" (a
/// null never violates the reference, unlike the `''` the older scoped tables could not use), and a
/// row that belongs to a workspace or a repository dies with it. Large artefacts (datasets,
/// adapters, the knowledge index) live in files under the app's roots; these rows only point at
/// them. The knowledge index itself is a cache database of its own (`knowledge::index`), so it is
/// rebuilt rather than backed up.
pub(crate) fn add_ai_platform_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS ai_model_registry (
            id              TEXT PRIMARY KEY,
            backend         TEXT NOT NULL,
            model           TEXT NOT NULL,
            digest          TEXT,
            family          TEXT,
            declared        TEXT NOT NULL DEFAULT '{}',
            tools_verified  INTEGER,
            verified_digest TEXT,
            conformance     TEXT,
            updated_at      INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS ai_evaluations (
            id           TEXT PRIMARY KEY,
            backend      TEXT NOT NULL,
            model        TEXT NOT NULL,
            digest       TEXT,
            adapter_id   TEXT,
            machine      TEXT NOT NULL DEFAULT '{}',
            score        REAL NOT NULL,
            tools_passed INTEGER,
            tools_total  INTEGER,
            report       TEXT NOT NULL,
            created_at   INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ai_evaluations_model ON ai_evaluations(backend, model, created_at);

        CREATE TABLE IF NOT EXISTS ai_experiences (
            id               TEXT PRIMARY KEY,
            created_at       INTEGER NOT NULL,
            workspace_id     TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
            project_id       TEXT REFERENCES projects(id) ON DELETE CASCADE,
            source           TEXT NOT NULL,
            signal           TEXT NOT NULL,
            provider         TEXT,
            model            TEXT,
            digest           TEXT,
            task             TEXT,
            run_ref          TEXT,
            prompt           TEXT,
            response         TEXT,
            detail           TEXT NOT NULL DEFAULT '{}',
            training_allowed INTEGER NOT NULL DEFAULT 0,
            quality          TEXT NOT NULL DEFAULT 'unreviewed',
            fingerprint      TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_ai_experiences_ws ON ai_experiences(workspace_id, created_at);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_experiences_fp ON ai_experiences(fingerprint) WHERE fingerprint IS NOT NULL;

        CREATE TABLE IF NOT EXISTS ai_memories (
            id           TEXT PRIMARY KEY,
            scope        TEXT NOT NULL,
            workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
            project_id   TEXT REFERENCES projects(id) ON DELETE CASCADE,
            task_ref     TEXT,
            kind         TEXT NOT NULL,
            title        TEXT NOT NULL,
            body         TEXT NOT NULL,
            status       TEXT NOT NULL,
            source       TEXT NOT NULL DEFAULT 'user',
            evidence     TEXT NOT NULL DEFAULT '[]',
            supersedes   TEXT,
            local_only   INTEGER NOT NULL DEFAULT 0,
            expires_at   INTEGER,
            created_at   INTEGER NOT NULL,
            updated_at   INTEGER NOT NULL,
            used_at      INTEGER,
            use_count    INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_ai_memories_scope ON ai_memories(status, scope, workspace_id, project_id);
        CREATE VIRTUAL TABLE IF NOT EXISTS ai_memories_fts USING fts5(
            memory_id UNINDEXED,
            title,
            body,
            tokenize = 'unicode61 remove_diacritics 2'
        );
        CREATE TRIGGER IF NOT EXISTS ai_memories_fts_insert AFTER INSERT ON ai_memories BEGIN
            DELETE FROM ai_memories_fts WHERE memory_id = new.id;
            INSERT INTO ai_memories_fts (memory_id, title, body) VALUES (new.id, new.title, new.body);
        END;
        CREATE TRIGGER IF NOT EXISTS ai_memories_fts_update AFTER UPDATE OF title, body ON ai_memories BEGIN
            DELETE FROM ai_memories_fts WHERE memory_id = old.id;
            INSERT INTO ai_memories_fts (memory_id, title, body) VALUES (new.id, new.title, new.body);
        END;
        CREATE TRIGGER IF NOT EXISTS ai_memories_fts_delete AFTER DELETE ON ai_memories BEGIN
            DELETE FROM ai_memories_fts WHERE memory_id = old.id;
        END;

        CREATE TABLE IF NOT EXISTS ai_memory_revisions (
            id        TEXT PRIMARY KEY,
            memory_id TEXT NOT NULL REFERENCES ai_memories(id) ON DELETE CASCADE,
            at        INTEGER NOT NULL,
            action    TEXT NOT NULL,
            title     TEXT NOT NULL DEFAULT '',
            body      TEXT NOT NULL DEFAULT '',
            actor     TEXT NOT NULL DEFAULT 'user'
        );
        CREATE INDEX IF NOT EXISTS idx_ai_memory_revisions ON ai_memory_revisions(memory_id, at);

        CREATE TABLE IF NOT EXISTS ai_knowledge_collections (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            kind         TEXT NOT NULL,
            path         TEXT NOT NULL DEFAULT '',
            local_only   INTEGER NOT NULL DEFAULT 0,
            enabled      INTEGER NOT NULL DEFAULT 1,
            created_at   INTEGER NOT NULL,
            updated_at   INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS ai_tool_audit (
            id           TEXT PRIMARY KEY,
            at           INTEGER NOT NULL,
            run_ref      TEXT,
            workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
            project_id   TEXT REFERENCES projects(id) ON DELETE CASCADE,
            provider     TEXT NOT NULL DEFAULT 'codeflow',
            model        TEXT,
            tool         TEXT NOT NULL,
            level        TEXT NOT NULL,
            args         TEXT NOT NULL DEFAULT '{}',
            outcome      TEXT NOT NULL,
            exit_code    INTEGER,
            duration_ms  INTEGER,
            detail       TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_ai_tool_audit_at ON ai_tool_audit(at);

        CREATE TABLE IF NOT EXISTS ai_datasets (
            id          TEXT PRIMARY KEY,
            name        TEXT NOT NULL,
            family      TEXT NOT NULL,
            path        TEXT NOT NULL,
            train_count INTEGER NOT NULL DEFAULT 0,
            valid_count INTEGER NOT NULL DEFAULT 0,
            test_count  INTEGER NOT NULL DEFAULT 0,
            manifest    TEXT NOT NULL DEFAULT '{}',
            created_at  INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS ai_training_runs (
            id          TEXT PRIMARY KEY,
            dataset_id  TEXT REFERENCES ai_datasets(id) ON DELETE SET NULL,
            base_model  TEXT NOT NULL,
            base_sha    TEXT NOT NULL DEFAULT '',
            family      TEXT NOT NULL,
            worker      TEXT NOT NULL,
            method      TEXT NOT NULL,
            params      TEXT NOT NULL DEFAULT '{}',
            status      TEXT NOT NULL,
            progress    TEXT NOT NULL DEFAULT '{}',
            log_path    TEXT NOT NULL DEFAULT '',
            out_dir     TEXT NOT NULL DEFAULT '',
            adapter_id  TEXT,
            error       TEXT,
            created_at  INTEGER NOT NULL,
            started_at  INTEGER,
            finished_at INTEGER
        );

        CREATE TABLE IF NOT EXISTS ai_model_adapters (
            id                TEXT PRIMARY KEY,
            name              TEXT NOT NULL,
            base_model        TEXT NOT NULL,
            base_sha          TEXT NOT NULL DEFAULT '',
            family            TEXT NOT NULL,
            dataset_id        TEXT REFERENCES ai_datasets(id) ON DELETE SET NULL,
            run_id            TEXT REFERENCES ai_training_runs(id) ON DELETE SET NULL,
            path              TEXT NOT NULL,
            format            TEXT NOT NULL,
            framework_version TEXT NOT NULL DEFAULT '',
            metrics           TEXT NOT NULL DEFAULT '{}',
            status            TEXT NOT NULL,
            evaluation_id     TEXT,
            created_at        INTEGER NOT NULL,
            published_at      INTEGER
        );
        "#,
    )?;
    // What keeps a memory from going stale unseen (`ai_memory::review`): the code it is about
    // (`anchors`, as JSON, found when it was last anchored at `anchor_head`), why it waits for the
    // user (`review`, JSON: the code changed under it, or a model found it contradicted), an
    // approved memory a new one seems to clash with (`conflicts_with`), and when the user last
    // kept it as it is (`confirmed_at`).
    for (column, ddl) in [
        ("anchors", "ALTER TABLE ai_memories ADD COLUMN anchors TEXT NOT NULL DEFAULT '[]';"),
        ("anchored_at", "ALTER TABLE ai_memories ADD COLUMN anchored_at INTEGER;"),
        ("anchor_head", "ALTER TABLE ai_memories ADD COLUMN anchor_head TEXT;"),
        ("review", "ALTER TABLE ai_memories ADD COLUMN review TEXT;"),
        ("conflicts_with", "ALTER TABLE ai_memories ADD COLUMN conflicts_with TEXT;"),
        ("confirmed_at", "ALTER TABLE ai_memories ADD COLUMN confirmed_at INTEGER;"),
        // Written by a model because the user asked it to (`ai_memory::By::AGENT_ON_REQUEST`).
        ("on_request", "ALTER TABLE ai_memories ADD COLUMN on_request INTEGER NOT NULL DEFAULT 0;"),
    ] {
        if !has_column(conn, "ai_memories", column)? {
            conn.execute_batch(ddl)?;
        }
    }
    if !has_column(conn, "ai_memory_revisions", "on_request")? {
        conn.execute_batch("ALTER TABLE ai_memory_revisions ADD COLUMN on_request INTEGER NOT NULL DEFAULT 0;")?;
    }
    // The other workspaces a workspace memory holds in, besides its own `workspace_id`
    // (`ai_memory::set_workspaces`): one memory for workspaces 1, 2 and 3, not for all of them.
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS ai_memory_workspaces (
            memory_id    TEXT NOT NULL REFERENCES ai_memories(id) ON DELETE CASCADE,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            PRIMARY KEY (memory_id, workspace_id)
        );
        CREATE INDEX IF NOT EXISTS idx_ai_memory_workspaces_ws ON ai_memory_workspaces(workspace_id);",
    )?;
    // Groups of workspaces — «Trabajo», «Personal» — and the memories that hold in every workspace
    // of one (`ai_memory::set_group`), the ones added to it later included.
    if table_exists(conn, "workspaces")? && !has_column(conn, "workspaces", "memory_group")? {
        conn.execute_batch("ALTER TABLE workspaces ADD COLUMN memory_group TEXT;")?;
    }
    if !has_column(conn, "ai_memories", "group_name")? {
        conn.execute_batch("ALTER TABLE ai_memories ADD COLUMN group_name TEXT;")?;
    }
    Ok(())
}


#[cfg(test)]
mod review_runs_migration_tests {
    use super::*;

    /// The rebuild keeps every row, backfills the repository key from `meta` (case-folded), turns a
    /// run whose project is gone into a repository-only one instead of failing, and runs once.
    #[test]
    fn review_runs_become_repo_keyed_and_keep_every_row() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            r#"PRAGMA foreign_keys = ON;
            CREATE TABLE projects (id TEXT PRIMARY KEY);
            CREATE TABLE review_runs (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                workspace_id TEXT NOT NULL, pr_id INTEGER NOT NULL, iter INTEGER NOT NULL,
                level TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', review_md TEXT NOT NULL,
                diff TEXT NOT NULL DEFAULT '', findings TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL);
            INSERT INTO projects VALUES ('p1');
            INSERT INTO review_runs VALUES ('r1','p1','w',7,1,'completo','{"repo_key":"GitHub:github.com/Acme/App"}','md','','[]','t1');
            PRAGMA foreign_keys = OFF;
            INSERT INTO review_runs VALUES ('r2','gone','w',8,1,'completo','not json','md','','[]','t2');
            PRAGMA foreign_keys = ON;"#,
        )
        .unwrap();

        allow_repo_only_review_runs(&conn).unwrap();
        allow_repo_only_review_runs(&conn).unwrap();

        let row = |id: &str| -> (Option<String>, String) {
            conn.query_row("SELECT project_id, repo_key FROM review_runs WHERE id = ?1", params![id], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap()
        };
        assert_eq!(row("r1"), (Some("p1".into()), "github:github.com/acme/app".into()));
        assert_eq!(row("r2"), (None, String::new()));
        // A link review's run: no project at all.
        conn.execute(
            "INSERT INTO review_runs (id, project_id, workspace_id, repo_key, pr_id, iter, level, review_md, created_at)
             VALUES ('r3', NULL, 'w', 'github:github.com/acme/app', 7, 2, 'completo', 'md', 't3')",
            [],
        )
        .unwrap();
        // The cascade still holds for project-backed runs.
        conn.execute("DELETE FROM projects WHERE id = 'p1'", []).unwrap();
        let left: i64 = conn.query_row("SELECT COUNT(*) FROM review_runs", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 2);
    }
}
